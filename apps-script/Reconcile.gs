/**
 * Reconcile.gs
 * 6-branch email mutation reconciliation, 60-minute order expiry job, and Admin manual match.
 */

function reconcileUnprocessedEmails_(actorLabel) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const emailSheet = ss.getSheetByName(SHEET_NAMES.BANK_EMAILS);
    const mutSheet = ss.getSheetByName(SHEET_NAMES.BANK_MUTATIONS);
    const ordersSheet = ss.getSheetByName(SHEET_NAMES.ORDERS);

    const emailRecords = readRecords_(emailSheet);
    const unprocessed = emailRecords.filter(function (r) {
      return r.processed !== true && String(r.processed).toUpperCase() !== 'TRUE';
    });

    if (unprocessed.length === 0) {
      return { processed: 0, matched: 0, anomalies: 0 };
    }

    const allowTestSender = getSecureProp_('ALLOW_TEST_SENDER', 'false').toLowerCase() === 'true';
    const orders = readRecords_(ordersSheet);
    const mutRowsToAppend = [];
    const emailProcessedUpdates = {};
    const orderStatusUpdates = {};
    const orderPaidAtUpdates = {};
    const now = new Date();
    const nowIso = now.toISOString();

    let matchedCount = 0;
    let anomalyCount = 0;

    for (let i = 0; i < unprocessed.length; i++) {
      const em = unprocessed[i];
      emailProcessedUpdates[String(em._rowIndex)] = true;

      const dkimPassed = em.dkim_pass === true || String(em.dkim_pass).toUpperCase() === 'TRUE';
      const isTest = em.is_test === true || String(em.is_test).toUpperCase() === 'TRUE';
      const dkimValid = dkimPassed || (allowTestSender && isTest);

      const parsed = parseBankEmail(em.subject, em.raw_body);
      const mutId = 'MUT-' + Utilities.getUuid().substring(0, 8).toUpperCase();

      if (!dkimValid) {
        anomalyCount++;
        mutRowsToAppend.push([
          mutId,
          em.email_row_id,
          parsed ? parsed.amount : 0,
          (parsed && parsed.txn_time) || em.received_at || nowIso,
          parsed ? parsed.sender_name : '',
          'REJECTED_SPOOF',
          '',
          'SYSTEM_DKIM_GATE',
          'Email ditolak: gagal DKIM atau berasal dari domain tidak resmi.'
        ]);
        continue;
      }

      if (!parsed) {
        anomalyCount++;
        mutRowsToAppend.push([
          mutId,
          em.email_row_id,
          0,
          em.received_at || nowIso,
          '',
          'UNMATCHED',
          '',
          'SYSTEM_PARSER',
          'Email tidak berisi nominal kredit masuk yang dapat diparsing.'
        ]);
        continue;
      }

      const match = matchBankMutation(
        {
          dkim_valid: true,
          amount: parsed.amount,
          txn_time: parsed.txn_time || em.received_at || nowIso
        },
        orders,
        now
      );

      mutRowsToAppend.push([
        mutId,
        em.email_row_id,
        parsed.amount,
        parsed.txn_time || em.received_at || nowIso,
        sanitizeSpreadsheetFormula(parsed.sender_name),
        match.match_status,
        match.order_id || '',
        actorLabel || 'SYSTEM_MAIL',
        match.note
      ]);

      if (match.match_status === 'MATCHED' && match.order_id) {
        const targetOrd = orders.find(function (o) { return o.order_id === match.order_id; });
        if (targetOrd) {
          targetOrd.status = 'PAID';
          targetOrd.paid_at = nowIso;
          orderStatusUpdates[String(targetOrd._rowIndex)] = 'PAID';
          orderPaidAtUpdates[String(targetOrd._rowIndex)] = nowIso;
          matchedCount++;
          appendAuditLog_(ss, actorLabel || 'SYSTEM_MAIL', 'AUTO_MATCH_PAID', 'ORDERS', targetOrd.order_id, 'PENDING_PAYMENT', 'PAID', 'Cocok mutasi ' + mutId + ' (' + parsed.amount + ')');
        }
      } else {
        anomalyCount++;
      }
    }

    if (mutRowsToAppend.length > 0) {
      appendRowsBatch_(mutSheet, mutRowsToAppend);
    }
    writeColumnValuesBatch_(emailSheet, 'processed', emailProcessedUpdates);
    if (matchedCount > 0) {
      writeColumnValuesBatch_(ordersSheet, 'status', orderStatusUpdates);
      writeColumnValuesBatch_(ordersSheet, 'paid_at', orderPaidAtUpdates);
      invalidateCatalogCache_();
    }
    SpreadsheetApp.flush();

    return {
      processed: unprocessed.length,
      matched: matchedCount,
      anomalies: anomalyCount
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Time-driven job (10 min): transitions expired PENDING_PAYMENT orders to EXPIRED and releases held quota.
 */
function expirePendingOrders() {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const ordersSheet = ss.getSheetByName(SHEET_NAMES.ORDERS);
    const orders = readRecords_(ordersSheet);
    const nowMs = Date.now();
    const statusUpdates = {};
    const expiredIds = [];

    for (let i = 0; i < orders.length; i++) {
      const ord = orders[i];
      if (String(ord.status || '').toUpperCase().trim() !== 'PENDING_PAYMENT') continue;
      const expMs = new Date(ord.expires_at).getTime();
      if (!isNaN(expMs) && nowMs > expMs) {
        statusUpdates[String(ord._rowIndex)] = 'EXPIRED';
        expiredIds.push(ord.order_id);
        appendAuditLog_(ss, 'SYSTEM_EXPIRY', 'AUTO_EXPIRE_ORDER', 'ORDERS', ord.order_id, 'PENDING_PAYMENT', 'EXPIRED', 'Batas waktu pembayaran berakhir');
      }
    }

    if (expiredIds.length > 0) {
      writeColumnValuesBatch_(ordersSheet, 'status', statusUpdates);
      SpreadsheetApp.flush();
      invalidateCatalogCache_();
    }

    return { status: 'ok', expired_count: expiredIds.length, expired_order_ids: expiredIds };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Admin manual match for UNMATCHED or LATE_PAYMENT mutations (mandatory reason + quota re-check on EXPIRED -> PAID).
 */
function manualMatchMutationAdmin(idToken, mutationId, orderId, reason) {
  const admin = requireAdmin_(idToken);
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    throw new Error('Alasan pencocokan manual wajib diisi untuk AUDIT_LOG.');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const mutSheet = ss.getSheetByName(SHEET_NAMES.BANK_MUTATIONS);
    const ordersSheet = ss.getSheetByName(SHEET_NAMES.ORDERS);

    const mutations = readRecords_(mutSheet);
    const mut = mutations.find(function (m) { return m.mutation_id === String(mutationId || '').trim(); });
    if (!mut) throw new Error('Mutasi tidak ditemukan: ' + mutationId);

    const mutStatus = String(mut.match_status || '').toUpperCase().trim();
    if (mutStatus === 'REJECTED_SPOOF') {
      throw new Error('Forbidden: Mutasi REJECTED_SPOOF tidak boleh dicocokkan manual.');
    }
    if (mutStatus !== 'UNMATCHED' && mutStatus !== 'LATE_PAYMENT') {
      throw new Error('Mutasi berstatus ' + mutStatus + ' tidak memerlukan pencocokan manual.');
    }

    const orders = readRecords_(ordersSheet);
    const targetOrd = orders.find(function (o) { return o.order_id === String(orderId || '').trim().toUpperCase(); });
    if (!targetOrd) throw new Error('Pesanan tidak ditemukan: ' + orderId);

    const oldOrderStatus = String(targetOrd.status || '').toUpperCase().trim();
    const trans = validateOrderTransition(oldOrderStatus, 'PAID');
    if (!trans.ok) {
      throw new Error(trans.error);
    }

    // Re-check live variant quota before approving EXPIRED -> PAID late payment
    if (oldOrderStatus === 'EXPIRED') {
      const variants = readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCT_VARIANTS));
      const orderItems = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDER_ITEMS));
      const availMap = calculateVariantAvailableQuota(variants, orders, orderItems, STATUS_HOLDS_QUOTA);
      const targetItems = orderItems.filter(function (it) { return it.order_id === targetOrd.order_id; });

      for (let i = 0; i < targetItems.length; i++) {
        const it = targetItems[i];
        const info = availMap[it.variant_id];
        if (!info || info.available < (parseInt(it.qty, 10) || 0)) {
          throw new Error(
            'QUOTA_EXCEEDED: Kuota varian ' + it.variant_id + ' sudah habis terpakai pembeli lain. Lakukan refund manual.'
          );
        }
      }
    }

    const nowIso = new Date().toISOString();
    const oMap = getHeaderMap_(ordersSheet);
    ordersSheet.getRange(targetOrd._rowIndex, oMap.status + 1).setValue('PAID');
    ordersSheet.getRange(targetOrd._rowIndex, oMap.paid_at + 1).setValue(nowIso);

    const mMap = getHeaderMap_(mutSheet);
    mutSheet.getRange(mut._rowIndex, mMap.match_status + 1).setValue('MATCHED');
    mutSheet.getRange(mut._rowIndex, mMap.order_id + 1).setValue(targetOrd.order_id);
    mutSheet.getRange(mut._rowIndex, mMap.matched_by + 1).setValue(admin.email);
    mutSheet.getRange(mut._rowIndex, mMap.note + 1).setValue('Manual match: ' + sanitizeSpreadsheetFormula(cleanReason));

    appendAuditLog_(ss, admin.email, 'MANUAL_MATCH', 'ORDERS', targetOrd.order_id, oldOrderStatus, 'PAID', cleanReason);
    SpreadsheetApp.flush();
    invalidateCatalogCache_();

    return { status: 'ok', order_id: targetOrd.order_id, mutation_id: mut.mutation_id, order_status: 'PAID' };
  } finally {
    lock.releaseLock();
  }
}
