/**
 * Setup.gs
 * Non-destructive 13-sheet 3NF schema initializer, Official Merch Event seeds,
 * and batch read/write helpers (Zero I/O in loops).
 */

var SHEET_NAMES = {
  CAMPAIGN: 'CAMPAIGN',
  PRODUCTS: 'PRODUCTS',
  PRODUCT_VARIANTS: 'PRODUCT_VARIANTS',
  SHIPPING_ZONES: 'SHIPPING_ZONES',
  ORDER_STATUS: 'ORDER_STATUS',
  SETTINGS: 'SETTINGS',
  CUSTOMERS: 'CUSTOMERS',
  ORDERS: 'ORDERS',
  ORDER_ITEMS: 'ORDER_ITEMS',
  SHIPMENTS: 'SHIPMENTS',
  BANK_EMAILS: 'BANK_EMAILS',
  BANK_MUTATIONS: 'BANK_MUTATIONS',
  AUDIT_LOG: 'AUDIT_LOG',
  DIM_DATE: 'DIM_DATE',
  DIM_PRODUCT_VARIANT: 'DIM_PRODUCT_VARIANT',
  DIM_SHIPPING_ZONE: 'DIM_SHIPPING_ZONE',
  DIM_PAYMENT_CHANNEL: 'DIM_PAYMENT_CHANNEL',
  FACT_ORDER_SALES: 'FACT_ORDER_SALES'
};

var SCHEMA_HEADERS = {
  CAMPAIGN: ['campaign_id', 'title', 'start_at', 'end_at', 'bank_name', 'account_no', 'account_holder', 'status'],
  PRODUCTS: ['product_id', 'campaign_id', 'name', 'description', 'image_url', 'is_active'],
  PRODUCT_VARIANTS: ['variant_id', 'product_id', 'sku', 'size', 'color', 'price', 'quota'],
  SHIPPING_ZONES: ['zone_id', 'zone_name', 'pickup_flag', 'flat_fee', 'is_active'],
  ORDER_STATUS: ['code', 'label', 'sort_order', 'holds_quota'],
  SETTINGS: ['key', 'value'],
  CUSTOMERS: ['customer_id', 'full_name', 'whatsapp', 'email', 'address', 'consent_pdp', 'consent_at'],
  ORDERS: ['order_id', 'customer_id', 'zone_id', 'subtotal', 'shipping_fee', 'unique_code', 'expected_amount', 'status', 'token_hash', 'created_at', 'expires_at', 'paid_at'],
  ORDER_ITEMS: ['order_item_id', 'order_id', 'variant_id', 'qty', 'unit_price', 'line_total'],
  SHIPMENTS: ['shipment_id', 'order_id', 'fulfillment_method', 'courier', 'tracking_no', 'shipped_at', 'picked_up_at'],
  BANK_EMAILS: ['email_row_id', 'message_id', 'received_at', 'from_header', 'subject', 'raw_body', 'auth_results', 'dkim_pass', 'is_test', 'processed'],
  BANK_MUTATIONS: ['mutation_id', 'email_row_id', 'amount', 'txn_time', 'sender_name', 'match_status', 'order_id', 'matched_by', 'note'],
  AUDIT_LOG: ['audit_id', 'actor', 'action', 'entity', 'entity_id', 'old_value', 'new_value', 'reason', 'created_at'],
  DIM_DATE: ['date_key', 'full_date', 'day_name', 'week_of_year', 'month', 'is_weekend'],
  DIM_PRODUCT_VARIANT: ['variant_key', 'product_id', 'product_name', 'sku', 'size', 'color', 'unit_price', 'quota'],
  DIM_SHIPPING_ZONE: ['zone_key', 'zone_name', 'fulfillment_type', 'flat_fee'],
  DIM_PAYMENT_CHANNEL: ['channel_key', 'issuer_nns', 'issuer_name', 'verification_mode'],
  FACT_ORDER_SALES: ['fact_id', 'order_id', 'order_item_id', 'date_key', 'variant_key', 'zone_key', 'channel_key', 'order_status', 'is_paid', 'qty', 'unit_price', 'gross_revenue', 'shipping_alloc', 'unique_code_alloc', 'payment_lag_minutes']
};

/**
 * Returns 0-based column index map keyed by header name.
 */
function getHeaderMap_(sheet) {
  if (!sheet || sheet.getLastRow() < 1 || sheet.getLastColumn() < 1) return {};
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const map = {};
  for (let i = 0; i < headers.length; i++) {
    const key = String(headers[i] || '').trim();
    if (key) map[key] = i;
  }
  return map;
}

/**
 * Reads all data rows as objects with 1-based sheet rowIndex in a single batch RPC.
 */
function readRecords_(sheet) {
  if (!sheet || sheet.getLastRow() <= 1 || sheet.getLastColumn() < 1) return [];
  const values = sheet.getDataRange().getValues();
  const headers = values[0];
  const records = [];
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    let hasValue = false;
    const obj = { _rowIndex: r + 1 };
    for (let c = 0; c < headers.length; c++) {
      const h = String(headers[c] || '').trim();
      if (!h) continue;
      obj[h] = row[c];
      if (row[c] !== '' && row[c] !== null && row[c] !== undefined) hasValue = true;
    }
    if (hasValue) records.push(obj);
  }
  return records;
}

/**
 * Appends multiple rows to a sheet using a single batch setValues call.
 */
function appendRowsBatch_(sheet, rows) {
  if (!sheet || !Array.isArray(rows) || rows.length === 0) return;
  const startRow = sheet.getLastRow() + 1;
  const colCount = rows[0].length;
  sheet.getRange(startRow, 1, rows.length, colCount).setValues(rows);
}

/**
 * Replaces a sheet's contents atomically with headers + rows in one batch write.
 */
function replaceSheetRecords_(sheet, headers, rows) {
  if (!sheet || !Array.isArray(headers) || headers.length === 0) return;
  sheet.clearContents();
  const matrix = [headers].concat(rows || []);
  sheet.getRange(1, 1, matrix.length, headers.length).setValues(matrix);
  sheet.setFrozenRows(1);
}

/**
 * Updates a single column across multiple rows in one batch write.
 */
function writeColumnValuesBatch_(sheet, headerName, rowUpdates) {
  if (!sheet || !rowUpdates || Object.keys(rowUpdates).length === 0) return;
  const hMap = getHeaderMap_(sheet);
  const colIdx = hMap[headerName];
  if (colIdx === undefined) return;
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return;
  const range = sheet.getRange(2, colIdx + 1, lastRow - 1, 1);
  const colValues = range.getValues();
  Object.keys(rowUpdates).forEach(function (rowIdxStr) {
    const idx = parseInt(rowIdxStr, 10) - 2;
    if (idx >= 0 && idx < colValues.length) {
      colValues[idx][0] = rowUpdates[rowIdxStr];
    }
  });
  range.setValues(colValues);
}

/**
 * Builds deterministic seed rows for Official Merch Event PO.
 */
function buildInitialSeedData_(now) {
  const baseNow = now instanceof Date ? now : new Date();
  const startAt = new Date(baseNow.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const endAt = new Date(baseNow.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();

  return {
    CAMPAIGN: [
      ['CMP-001', 'Official Merch Event PO Batch 1', startAt, endAt, 'QRIS ShopeePay Merchant', 'QRIS_DYNAMIC', 'Official Merch Event', 'ACTIVE']
    ],
    PRODUCTS: [
      ['PRD-001', 'CMP-001', 'Kaos Oversize Official Merch', 'Katun combed 24s sablon plastisol edisi terbatas.', 'assets://PRD-001', true],
      ['PRD-002', 'CMP-001', 'Hoodie Boxy Merch', 'Fleece tebal 330gsm potongan boxy dengan bordir dada.', 'assets://PRD-002', true],
      ['PRD-003', 'CMP-001', 'Tote Bag Kanvas', 'Kanvas marsoto tebal muat laptop 14 inci.', 'assets://PRD-003', true],
      ['PRD-004', 'CMP-001', 'Sticker Pack Vinyl', 'Isi 6 stiker vinyl laminasi tahan air.', 'assets://PRD-004', true]
    ],
    PRODUCT_VARIANTS: [
      ['VAR-001', 'PRD-001', 'KAOS-NAVY-S', 'S', 'Navy', 135000, 20],
      ['VAR-002', 'PRD-001', 'KAOS-NAVY-M', 'M', 'Navy', 135000, 30],
      ['VAR-003', 'PRD-001', 'KAOS-NAVY-L', 'L', 'Navy', 135000, 30],
      ['VAR-004', 'PRD-001', 'KAOS-NAVY-XL', 'XL', 'Navy', 135000, 15],
      ['VAR-005', 'PRD-002', 'HOODIE-CREAM-M', 'M', 'Cream', 285000, 15],
      ['VAR-006', 'PRD-002', 'HOODIE-CREAM-L', 'L', 'Cream', 285000, 20],
      ['VAR-007', 'PRD-002', 'HOODIE-CREAM-XL', 'XL', 'Cream', 285000, 10],
      ['VAR-008', 'PRD-003', 'TOTE-NAVY-ALL', 'All Size', 'Navy', 75000, 40],
      ['VAR-009', 'PRD-004', 'STICKER-MIX-ALL', 'All Size', 'Mix', 25000, 50]
    ],
    SHIPPING_ZONES: [
      ['ZON-01', 'Jabodetabek', false, 15000, true],
      ['ZON-02', 'Pulau Jawa', false, 25000, true],
      ['ZON-03', 'Luar Jawa', false, 45000, true],
      ['ZON-04', 'Ambil di Event', true, 0, true]
    ],
    ORDER_STATUS: [
      ['PENDING_PAYMENT', 'Menunggu Pembayaran', 1, true],
      ['PAID', 'Sudah Dibayar', 2, true],
      ['IN_PRODUCTION', 'Dalam Produksi', 3, true],
      ['READY', 'Siap Kirim / Ambil', 4, true],
      ['SHIPPED', 'Dalam Pengiriman', 5, true],
      ['PICKED_UP', 'Sudah Diambil', 6, true],
      ['COMPLETED', 'Selesai', 7, true],
      ['EXPIRED', 'Kedaluwarsa', 8, false],
      ['CANCELLED', 'Dibatalkan', 9, false],
      ['REFUNDED', 'Dana Dikembalikan', 10, false]
    ],
    SETTINGS: [
      ['payment_window_minutes', '1440'],
      ['unique_code_min', '1'],
      ['unique_code_max', '999']
    ]
  };
}

/**
 * Initializes all 13 sheets non-destructively (safe to re-run without overwriting existing rows).
 */
function setupPreOrderSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const seeds = buildInitialSeedData_(new Date());
  const created = [];

  Object.keys(SCHEMA_HEADERS).forEach(function (name) {
    let sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
      created.push(name);
    }
    if (sheet.getLastRow() === 0) {
      const headers = SCHEMA_HEADERS[name];
      const rows = [headers].concat(seeds[name] || []);
      sheet.getRange(1, 1, rows.length, headers.length).setValues(rows);
      sheet.setFrozenRows(1);
    }
  });

  return { status: 'ok', sheets_checked: Object.keys(SCHEMA_HEADERS).length, created: created };
}
