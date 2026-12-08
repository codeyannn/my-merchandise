/**
 * Reconcile.gs
 * 6-branch email mutation reconciliation, 60-minute order expiry job, and Admin manual match.
 */

function reconcileUnprocessedEmails_(actorLabel) {
  const lock = LockService.getScriptLock();
  // Use tryLock on scheduled jobs so transient trigger overlap skips gracefully without failure emails.
  if (!lock.tryLock(10000)) {
    return { status: 'skipped_locked', processed: 0, matched: 0, anomalies: 0 };
  }
  let ss = null;
  let resultSummary = null;
  const newlyPaidNotifs = [];
  try {
    ss = SpreadsheetApp.getActiveSpreadsheet();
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
    const existingMuts = readRecords_(mutSheet);
    const seenMutIds = new Set();
    existingMuts.forEach(function (m) {
      const id = String(m.mutation_id || '').trim();
      if (id) seenMutIds.add(id);
    });
    const variants = readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCT_VARIANTS));
    const orderItems = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDER_ITEMS));

    const mutRowsToAppend = [];
    const emailProcessedUpdates = {};
    const orderStatusUpdates = {};
    const orderPaidAtUpdates = {};
    const now = new Date();
    const nowIso = now.toISOString();

    let matchedCount = 0;
    let anomalyCount = 0;

    const applySingleMutation = function (em, mutId, parsed, isCsvRow) {
      const match = matchBankMutation(
        {
          dkim_valid: true,
          amount: parsed.amount,
          txn_time: parsed.txn_time || em.received_at || nowIso
        },
        orders,
        now
      );

      let finalStatus = match.match_status;
      let finalOrderId = match.order_id || '';
      let finalNote = match.note;

      if (finalStatus === 'MATCHED' && finalOrderId) {
        const targetOrd = orders.find(function (o) { return o.order_id === finalOrderId; });
        if (targetOrd) {
          const prevStatus = String(targetOrd.status || '').toUpperCase().trim();
          let quotaOk = true;
          if (match.recovered_from_expired) {
            const availMap = calculateVariantAvailableQuota(variants, orders, orderItems, STATUS_HOLDS_QUOTA);
            const targetItems = orderItems.filter(function (it) { return it.order_id === targetOrd.order_id; });
            for (let k = 0; k < targetItems.length; k++) {
              const info = availMap[targetItems[k].variant_id];
              if (!info || info.available < (parseInt(targetItems[k].qty, 10) || 0)) {
                quotaOk = false;
                break;
              }
            }
          }

          if (quotaOk) {
            targetOrd.status = 'PAID';
            targetOrd.paid_at = nowIso;
            orderStatusUpdates[String(targetOrd._rowIndex)] = 'PAID';
            orderPaidAtUpdates[String(targetOrd._rowIndex)] = nowIso;
            matchedCount++;
            newlyPaidNotifs.push({ order_id: targetOrd.order_id, old_status: prevStatus });
            appendAuditLog_(
              ss,
              actorLabel || 'SYSTEM_MAIL',
              match.recovered_from_expired ? 'AUTO_MATCH_H1_PAID' : 'AUTO_MATCH_PAID',
              'ORDERS',
              targetOrd.order_id,
              prevStatus,
              'PAID',
              'Cocok mutasi ' + mutId + ' (' + parsed.amount + ')' + (isCsvRow ? ' via CSV ShopeePay' : '')
            );
          } else {
            finalStatus = 'LATE_PAYMENT';
            finalNote = 'Pembayaran H+1 valid, tetapi kuota varian sudah habis. Perlu review/refund admin.';
            anomalyCount++;
          }
        }
      } else {
        anomalyCount++;
      }

      mutRowsToAppend.push([
        mutId,
        em.email_row_id,
        parsed.amount,
        parsed.txn_time || em.received_at || nowIso,
        sanitizeSpreadsheetFormula(parsed.sender_name),
        finalStatus,
        finalOrderId,
        actorLabel || 'SYSTEM_MAIL',
        finalNote
      ]);
    };

    for (let i = 0; i < unprocessed.length; i++) {
      const em = unprocessed[i];
      emailProcessedUpdates[String(em._rowIndex)] = true;

      const dkimPassed = em.dkim_pass === true || String(em.dkim_pass).toUpperCase() === 'TRUE';
      const isTest = em.is_test === true || String(em.is_test).toUpperCase() === 'TRUE';
      const dkimValid = dkimPassed || (allowTestSender && isTest);

      const csvRes = parseShopeePaySettlementCsv(em.raw_body);
      if (csvRes) {
        if (!dkimValid) {
          anomalyCount++;
          mutRowsToAppend.push([
            'MUT-' + Utilities.getUuid().substring(0, 8).toUpperCase(),
            em.email_row_id,
            csvRes.payments.length > 0 ? csvRes.payments[0].amount : 0,
            em.received_at || nowIso,
            '',
            'REJECTED_SPOOF',
            '',
            'SYSTEM_DKIM_GATE',
            'Lampiran CSV ditolak: gagal DKIM atau domain pengirim tidak resmi.'
          ]);
          continue;
        }
        // Skip emails containing only Withdrawal rows cleanly without creating false anomalies.
        for (let pIdx = 0; pIdx < csvRes.payments.length; pIdx++) {
          const p = csvRes.payments[pIdx];
          const mutId = p.txn_id
            ? 'MUT-SP-' + p.txn_id
            : 'MUT-' + Utilities.getUuid().substring(0, 8).toUpperCase();
          if (seenMutIds.has(mutId)) {
            continue;
          }
          seenMutIds.add(mutId);
          applySingleMutation(em, mutId, p, true);
        }
        continue;
      }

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

      applySingleMutation(em, mutId, parsed, false);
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

    resultSummary = {
      processed: unprocessed.length,
      matched: matchedCount,
      anomalies: anomalyCount
    };
  } finally {
    lock.releaseLock();
  }

  if (ss && typeof sendOrderStatusUpdateEmail_ === 'function') {
    newlyPaidNotifs.forEach(function (n) {
      sendOrderStatusUpdateEmail_(ss, n.order_id, n.old_status, 'PAID', {});
    });
  }

  return resultSummary;
}

/**
 * Time-driven job (10 min): transitions expired PENDING_PAYMENT orders to EXPIRED and releases held quota.
 */
function expirePendingOrders() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { status: 'skipped_locked', expired_count: 0, expired_order_ids: [] };
  }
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
  let ss = null;
  let matchedOrderId = '';
  let matchedMutId = '';
  let prevOrderStatus = '';
  try {
    ss = SpreadsheetApp.getActiveSpreadsheet();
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

    matchedOrderId = targetOrd.order_id;
    matchedMutId = mut.mutation_id;
    prevOrderStatus = oldOrderStatus;
  } finally {
    lock.releaseLock();
  }

  if (ss && matchedOrderId && typeof sendOrderStatusUpdateEmail_ === 'function') {
    sendOrderStatusUpdateEmail_(ss, matchedOrderId, prevOrderStatus, 'PAID', { reason: cleanReason });
  }

  return { status: 'ok', order_id: matchedOrderId, mutation_id: matchedMutId, order_status: 'PAID' };
}
