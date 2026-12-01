/**
 * Reports.gs
 * Admin summary metrics, vendor production size recap, financial reconciliation,
 * and automated 10-rule Data Quality Audit (DAMA-DMBOK Ch. 13).
 */

function getAdminDashboardSummary(idToken) {
  requireAdmin_(idToken);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const orders = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDERS));
  const mutations = readRecords_(ss.getSheetByName(SHEET_NAMES.BANK_MUTATIONS));

  let pendingCount = 0;
  let paidOrAboveCount = 0;
  let totalExpectedRevenue = 0;

  orders.forEach(function (o) {
    const st = String(o.status || '').toUpperCase().trim();
    if (st === 'PENDING_PAYMENT') {
      pendingCount++;
    } else if (['PAID', 'IN_PRODUCTION', 'READY', 'SHIPPED', 'PICKED_UP', 'COMPLETED'].indexOf(st) !== -1) {
      paidOrAboveCount++;
      totalExpectedRevenue += Number(o.expected_amount) || 0;
    }
  });

  const anomalyCount = mutations.filter(function (m) {
    const ms = String(m.match_status || '').toUpperCase().trim();
    return ms === 'UNMATCHED' || ms === 'LATE_PAYMENT' || ms === 'DUPLICATE_PAYMENT' || ms === 'REJECTED_SPOOF';
  }).length;

  return {
    status: 'ok',
    total_orders: orders.length,
    pending_orders: pendingCount,
    paid_orders: paidOrAboveCount,
    total_revenue: totalExpectedRevenue,
    formatted_revenue: formatRupiah(totalExpectedRevenue),
    anomaly_count: anomalyCount
  };
}

function runDataQualityAudit_(ss) {
  const variants = readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCT_VARIANTS));
  const orders = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDERS));
  const orderItems = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDER_ITEMS));
  const emails = readRecords_(ss.getSheetByName(SHEET_NAMES.BANK_EMAILS));
  const mutations = readRecords_(ss.getSheetByName(SHEET_NAMES.BANK_MUTATIONS));
  const auditLogs = readRecords_(ss.getSheetByName(SHEET_NAMES.AUDIT_LOG));

  const pendingAmtSet = new Set();
  let dq01Dup = 0;
  let dq03Math = 0;
  const orderIds = new Set();
  const itemsByOrder = {};
  const paidOrderIds = new Set();

  orders.forEach(function (o) {
    orderIds.add(o.order_id);
    const st = String(o.status || '').toUpperCase().trim();
    const exp = Math.round(Number(o.expected_amount) || 0);
    if (st === 'PENDING_PAYMENT') {
      if (pendingAmtSet.has(exp)) dq01Dup++;
      pendingAmtSet.add(exp);
    }
    const calc = Math.round((Number(o.subtotal) || 0) + (Number(o.shipping_fee) || 0) + (Number(o.unique_code) || 0));
    if (calc !== exp) dq03Math++;
    if (['PAID', 'IN_PRODUCTION', 'READY', 'SHIPPED', 'PICKED_UP', 'COMPLETED'].indexOf(st) !== -1) {
      paidOrderIds.add(o.order_id);
    }
  });

  const variantIds = new Set(variants.map(function (v) { return v.variant_id; }));
  let dq04Fk = 0;
  orderItems.forEach(function (it) {
    if (!orderIds.has(it.order_id) || !variantIds.has(it.variant_id)) dq04Fk++;
    itemsByOrder[it.order_id] = (itemsByOrder[it.order_id] || 0) + 1;
  });

  let dq05EmptyOrder = 0;
  orders.forEach(function (o) {
    if (!itemsByOrder[o.order_id]) dq05EmptyOrder++;
  });

  const availMap = calculateVariantAvailableQuota(variants, orders, orderItems, STATUS_HOLDS_QUOTA);
  let dq02Oversell = 0;
  Object.keys(availMap).forEach(function (vid) {
    if (availMap[vid].held_qty > availMap[vid].quota) dq02Oversell++;
  });

  const msgSeen = new Set();
  let dq07DupMsg = 0;
  const dkimPassByEmailId = {};
  emails.forEach(function (e) {
    if (msgSeen.has(e.message_id)) dq07DupMsg++;
    msgSeen.add(e.message_id);
    dkimPassByEmailId[e.email_row_id] = e.dkim_pass === true || String(e.dkim_pass).toUpperCase() === 'TRUE' || e.is_test === true || String(e.is_test).toUpperCase() === 'TRUE';
  });

  let dq08SpoofMatched = 0;
  const matchedOrderIds = new Set();
  mutations.forEach(function (m) {
    const ms = String(m.match_status || '').toUpperCase().trim();
    if (ms === 'MATCHED') {
      if (m.order_id) matchedOrderIds.add(m.order_id);
      if (m.email_row_id && dkimPassByEmailId[m.email_row_id] === false) dq08SpoofMatched++;
    }
  });

  const manualPaidOrderIds = new Set();
  auditLogs.forEach(function (a) {
    if (a.entity === 'ORDERS' && a.new_value === 'PAID') {
      manualPaidOrderIds.add(a.entity_id);
    }
  });

  let dq06PaidWithoutProof = 0;
  paidOrderIds.forEach(function (oid) {
    if (!matchedOrderIds.has(oid) && !manualPaidOrderIds.has(oid)) dq06PaidWithoutProof++;
  });

  return [
    { id: 'DQ-01', rule: 'Tidak ada duplikasi expected_amount pada PENDING_PAYMENT', violations: dq01Dup, pass: dq01Dup === 0 },
    { id: 'DQ-02', rule: 'Total qty tertahan tidak melebihi kuota varian', violations: dq02Oversell, pass: dq02Oversell === 0 },
    { id: 'DQ-03', rule: 'expected_amount === subtotal + shipping_fee + unique_code', violations: dq03Math, pass: dq03Math === 0 },
    { id: 'DQ-04', rule: 'Integritas referensi ORDER_ITEMS -> ORDERS & PRODUCT_VARIANTS', violations: dq04Fk, pass: dq04Fk === 0 },
    { id: 'DQ-05', rule: 'Setiap pesanan memiliki minimal 1 item', violations: dq05EmptyOrder, pass: dq05EmptyOrder === 0 },
    { id: 'DQ-06', rule: 'Setiap pesanan PAID memiliki bukti mutasi MATCHED atau log audit', violations: dq06PaidWithoutProof, pass: dq06PaidWithoutProof === 0 },
    { id: 'DQ-07', rule: 'Tidak ada duplikasi message_id pada BANK_EMAILS', violations: dq07DupMsg, pass: dq07DupMsg === 0 },
    { id: 'DQ-08', rule: 'Email gagal DKIM tidak boleh berstatus MATCHED', violations: dq08SpoofMatched, pass: dq08SpoofMatched === 0 }
  ];
}

function getAdminReports(idToken, reportType) {
  requireAdmin_(idToken);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const orders = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDERS));
  const orderItems = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDER_ITEMS));
  const variants = readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCT_VARIANTS));
  const products = readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCTS));
  const mutations = readRecords_(ss.getSheetByName(SHEET_NAMES.BANK_MUTATIONS));

  const prodById = {};
  products.forEach(function (p) { prodById[p.product_id] = p; });
  const varById = {};
  variants.forEach(function (v) { varById[v.variant_id] = v; });

  const paidStatuses = ['PAID', 'IN_PRODUCTION', 'READY', 'SHIPPED', 'PICKED_UP', 'COMPLETED'];
  const paidOrderIds = new Set();
  let orderSubtotalTotal = 0;
  let orderShippingTotal = 0;
  let orderUniqueCodeTotal = 0;
  let orderExpectedTotal = 0;

  orders.forEach(function (o) {
    if (paidStatuses.indexOf(String(o.status || '').toUpperCase().trim()) !== -1) {
      paidOrderIds.add(o.order_id);
      orderSubtotalTotal += Number(o.subtotal) || 0;
      orderShippingTotal += Number(o.shipping_fee) || 0;
      orderUniqueCodeTotal += Number(o.unique_code) || 0;
      orderExpectedTotal += Number(o.expected_amount) || 0;
    }
  });

  const recapByVariant = {};
  orderItems.forEach(function (it) {
    if (!paidOrderIds.has(it.order_id)) return;
    const v = varById[it.variant_id] || {};
    const p = prodById[v.product_id] || {};
    if (!recapByVariant[it.variant_id]) {
      recapByVariant[it.variant_id] = {
        variant_id: it.variant_id,
        sku: v.sku || it.variant_id,
        product_name: p.name || '-',
        size: v.size || '-',
        color: v.color || '-',
        qty_to_produce: 0,
        gross_value: 0
      };
    }
    recapByVariant[it.variant_id].qty_to_produce += Number(it.qty) || 0;
    recapByVariant[it.variant_id].gross_value += Number(it.line_total) || 0;
  });

  let mutationsMatchedTotal = 0;
  const anomalies = [];
  mutations.forEach(function (m) {
    const ms = String(m.match_status || '').toUpperCase().trim();
    if (ms === 'MATCHED') {
      mutationsMatchedTotal += Number(m.amount) || 0;
    } else if (['LATE_PAYMENT', 'DUPLICATE_PAYMENT', 'UNMATCHED', 'REJECTED_SPOOF'].indexOf(ms) !== -1) {
      anomalies.push({
        mutation_id: m.mutation_id,
        match_status: ms,
        amount: Number(m.amount) || 0,
        order_id: m.order_id || '',
        note: m.note || ''
      });
    }
  });

  return {
    status: 'ok',
    report_type: reportType || 'all',
    production_recap: Object.keys(recapByVariant).map(function (k) { return recapByVariant[k]; }),
    reconciliation: {
      paid_orders_count: paidOrderIds.size,
      orders_subtotal: orderSubtotalTotal,
      orders_shipping_fee: orderShippingTotal,
      orders_unique_code: orderUniqueCodeTotal,
      orders_expected_total: orderExpectedTotal,
      mutations_matched_total: mutationsMatchedTotal,
      variance: mutationsMatchedTotal - orderExpectedTotal,
      anomalies: anomalies
    },
    data_quality: runDataQualityAudit_(ss)
  };
}
