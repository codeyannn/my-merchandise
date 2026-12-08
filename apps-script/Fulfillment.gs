/**
 * Fulfillment.gs
 * Admin order listing, bank mutation/email viewer, production & shipment state updates,
 * and manual payment confirmation / refund handling.
 */

function listOrdersAdmin(idToken, filters) {
  requireAdmin_(idToken);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const f = filters || {};
  const statusFilter = String(f.status || '').toUpperCase().trim();

  const orders = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDERS)).reverse();
  const customers = readRecords_(ss.getSheetByName(SHEET_NAMES.CUSTOMERS));
  const items = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDER_ITEMS));
  const variants = readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCT_VARIANTS));
  const products = readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCTS));
  const zones = readRecords_(ss.getSheetByName(SHEET_NAMES.SHIPPING_ZONES));
  const shipments = readRecords_(ss.getSheetByName(SHEET_NAMES.SHIPMENTS));

  const custById = {};
  customers.forEach(function (c) { custById[c.customer_id] = c; });
  const varById = {};
  variants.forEach(function (v) { varById[v.variant_id] = v; });
  const prodById = {};
  products.forEach(function (p) { prodById[p.product_id] = p; });
  const zoneById = {};
  zones.forEach(function (z) { zoneById[z.zone_id] = z; });
  const shipByOrder = {};
  shipments.forEach(function (s) { shipByOrder[s.order_id] = s; });

  const itemsByOrder = {};
  items.forEach(function (it) {
    const v = varById[it.variant_id] || {};
    const p = prodById[v.product_id] || {};
    if (!itemsByOrder[it.order_id]) itemsByOrder[it.order_id] = [];
    itemsByOrder[it.order_id].push({
      variant_id: it.variant_id,
      sku: v.sku || '',
      product_name: p.name || it.variant_id,
      size: v.size || '',
      color: v.color || '',
      qty: Number(it.qty) || 0,
      unit_price: Number(it.unit_price) || 0
    });
  });

  const result = [];
  for (let i = 0; i < orders.length; i++) {
    const ord = orders[i];
    const st = String(ord.status || '').toUpperCase().trim();
    if (statusFilter && st !== statusFilter) continue;

    const cust = custById[ord.customer_id] || {};
    const zone = zoneById[ord.zone_id] || {};
    const ship = shipByOrder[ord.order_id] || null;
    result.push({
      order_id: ord.order_id,
      status: st,
      customer_name: cust.full_name || '-',
      customer_whatsapp: cust.whatsapp || '-',
      customer_email: cust.email || '-',
      customer_address: cust.address || '-',
      zone_name: zone.zone_name || ord.zone_id,
      is_pickup: zone.pickup_flag === true || String(zone.pickup_flag).toUpperCase() === 'TRUE',
      subtotal: Number(ord.subtotal) || 0,
      shipping_fee: Number(ord.shipping_fee) || 0,
      unique_code: Number(ord.unique_code) || 0,
      expected_amount: Number(ord.expected_amount) || 0,
      formatted_expected_amount: formatRupiah(ord.expected_amount),
      created_at: ord.created_at,
      expires_at: ord.expires_at,
      paid_at: ord.paid_at || '',
      items: itemsByOrder[ord.order_id] || [],
      shipment: ship ? {
        fulfillment_method: ship.fulfillment_method,
        courier: ship.courier,
        tracking_no: ship.tracking_no,
        shipped_at: ship.shipped_at,
        picked_up_at: ship.picked_up_at
      } : null
    });
  }

  return { status: 'ok', items: result };
}

function listMutationsAdmin(idToken, statusFilter) {
  requireAdmin_(idToken);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const filter = String(statusFilter || '').toUpperCase().trim();

  const mutations = readRecords_(ss.getSheetByName(SHEET_NAMES.BANK_MUTATIONS)).reverse();
  const emails = readRecords_(ss.getSheetByName(SHEET_NAMES.BANK_EMAILS));
  const emailById = {};
  emails.forEach(function (e) { emailById[e.email_row_id] = e; });

  const items = [];
  for (let i = 0; i < mutations.length; i++) {
    const m = mutations[i];
    const ms = String(m.match_status || '').toUpperCase().trim();
    if (filter && ms !== filter) continue;

    const em = emailById[m.email_row_id] || {};
    items.push({
      mutation_id: m.mutation_id,
      email_row_id: m.email_row_id,
      amount: Number(m.amount) || 0,
      formatted_amount: formatRupiah(m.amount),
      txn_time: m.txn_time,
      sender_name: m.sender_name || '-',
      match_status: ms,
      order_id: m.order_id || '',
      matched_by: m.matched_by || '',
      note: m.note || '',
      email_from: em.from_header || '',
      email_subject: em.subject || '',
      dkim_pass: em.dkim_pass === true || String(em.dkim_pass).toUpperCase() === 'TRUE',
      is_test: em.is_test === true || String(em.is_test).toUpperCase() === 'TRUE'
    });
  }

  return { status: 'ok', items: items };
}

/**
 * Transitions an order along the validated state machine and updates SHIPMENTS / AUDIT_LOG.
 */
function updateOrderFulfillmentAdmin(idToken, payload) {
  const admin = requireAdmin_(idToken);
  const input = payload || {};
  const orderId = String(input.order_id || '').trim().toUpperCase();
  const nextStatus = String(input.next_status || '').trim().toUpperCase();
  const reason = String(input.reason || '').trim();

  if (!orderId || !nextStatus) {
    throw new Error('order_id dan next_status wajib diisi.');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  let ss = null;
  let oldStatus = '';
  try {
    ss = SpreadsheetApp.getActiveSpreadsheet();
    const ordersSheet = ss.getSheetByName(SHEET_NAMES.ORDERS);
    const orders = readRecords_(ordersSheet);
    const target = orders.find(function (o) { return o.order_id === orderId; });
    if (!target) throw new Error('Pesanan tidak ditemukan: ' + orderId);

    oldStatus = String(target.status || '').toUpperCase().trim();
    const trans = validateOrderTransition(oldStatus, nextStatus);
    if (!trans.ok) {
      throw new Error(trans.error);
    }

    if ((nextStatus === 'PAID' || nextStatus === 'REFUNDED') && !reason) {
      throw new Error('Alasan wajib diisi untuk konfirmasi bayar manual atau refund.');
    }

    const nowIso = new Date().toISOString();
    const oMap = getHeaderMap_(ordersSheet);

    if (nextStatus === 'PAID' && oldStatus === 'EXPIRED') {
      const variants = readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCT_VARIANTS));
      const orderItems = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDER_ITEMS));
      const availMap = calculateVariantAvailableQuota(variants, orders, orderItems, STATUS_HOLDS_QUOTA);
      const targetItems = orderItems.filter(function (it) { return it.order_id === orderId; });
      for (let i = 0; i < targetItems.length; i++) {
        const it = targetItems[i];
        const info = availMap[it.variant_id];
        if (!info || info.available < (parseInt(it.qty, 10) || 0)) {
          throw new Error('QUOTA_EXCEEDED: Stok varian ' + it.variant_id + ' tidak mencukupi.');
        }
      }
    }

    if (nextStatus === 'SHIPPED') {
      const shipInput = input.shipment || {};
      const courier = sanitizeSpreadsheetFormula(shipInput.courier || input.courier || '');
      const trackingNo = sanitizeSpreadsheetFormula(shipInput.tracking_no || input.tracking_no || '');
      if (!courier || !trackingNo) {
        throw new Error('Nama kurir dan nomor resi wajib diisi saat status diubah ke SHIPPED.');
      }
      const shipSheet = ss.getSheetByName(SHEET_NAMES.SHIPMENTS);
      const ships = readRecords_(shipSheet);
      const existingShip = ships.find(function (s) { return s.order_id === orderId; });
      const rowData = [
        existingShip ? existingShip.shipment_id : 'SHP-' + orderId.slice(4),
        orderId,
        'DELIVERY',
        courier,
        trackingNo,
        nowIso,
        ''
      ];
      if (existingShip) {
        shipSheet.getRange(existingShip._rowIndex, 1, 1, rowData.length).setValues([rowData]);
      } else {
        appendRowsBatch_(shipSheet, [rowData]);
      }
    } else if (nextStatus === 'PICKED_UP') {
      const shipSheet = ss.getSheetByName(SHEET_NAMES.SHIPMENTS);
      const ships = readRecords_(shipSheet);
      const existingShip = ships.find(function (s) { return s.order_id === orderId; });
      const rowData = [
        existingShip ? existingShip.shipment_id : 'SHP-' + orderId.slice(4),
        orderId,
        'PICKUP_EVENT',
        'BOOTH_EVENT',
        'PICKED_UP',
        '',
        nowIso
      ];
      if (existingShip) {
        shipSheet.getRange(existingShip._rowIndex, 1, 1, rowData.length).setValues([rowData]);
      } else {
        appendRowsBatch_(shipSheet, [rowData]);
      }
    }

    ordersSheet.getRange(target._rowIndex, oMap.status + 1).setValue(nextStatus);
    if (nextStatus === 'PAID' && !target.paid_at) {
      ordersSheet.getRange(target._rowIndex, oMap.paid_at + 1).setValue(nowIso);
    }

    appendAuditLog_(
      ss,
      admin.email,
      'ADMIN_UPDATE_STATUS',
      'ORDERS',
      orderId,
      oldStatus,
      nextStatus,
      reason || ('Update fulfillment -> ' + nextStatus)
    );
    SpreadsheetApp.flush();

    if (STATUS_HOLDS_QUOTA[oldStatus] !== STATUS_HOLDS_QUOTA[nextStatus]) {
      invalidateCatalogCache_();
    }
  } finally {
    lock.releaseLock();
  }

  // Send buyer notification outside ScriptLock so SMTP latency never blocks concurrent checkouts.
  const shipInput = input.shipment || {};
  const mailRes = typeof sendOrderStatusUpdateEmail_ === 'function'
    ? sendOrderStatusUpdateEmail_(ss, orderId, oldStatus, nextStatus, {
        courier: shipInput.courier || input.courier || '',
        tracking_no: shipInput.tracking_no || input.tracking_no || '',
        reason: reason
      })
    : { sent: false };

  return {
    status: 'ok',
    order_id: orderId,
    old_status: oldStatus,
    new_status: nextStatus,
    buyer_notified: Boolean(mailRes && mailRes.sent)
  };
}
