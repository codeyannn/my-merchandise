/**
 * logic.test.js
 * Deterministic Node.js unit tests for PreOrderMerchApp pure domain logic (Logic.gs).
 */

const assert = require('assert');
const {
  STATUS_HOLDS_QUOTA,
  formatRupiah,
  sanitizeSpreadsheetFormula,
  escapeCsvCell,
  isValidIndonesianWhatsApp,
  isValidEmail,
  validateOrderTransition,
  calculateVariantAvailableQuota,
  allocateUniqueOrderCode,
  computeCrc16Ccitt,
  generateDynamicQrisPayload,
  validateCheckoutPayload,
  verifyDkimHeader,
  parseBankEmail,
  resolveQrisIssuerName,
  parseShopeePaySettlementCsv,
  matchBankMutation,
  buildStarSchemaDataMart,
  computeBiMetrics
} = require('../apps-script/Logic.gs');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log('  PASS:', name);
    passed++;
  } catch (err) {
    console.error('  FAIL:', name, '-', err.message);
    failed++;
  }
}

console.log('Running PreOrderMerchApp Logic.gs unit tests...\n');

test('Stock=1 race condition: serial checkouts grant 1 and reject 1 with QUOTA_EXCEEDED', () => {
  const variants = [{ variant_id: 'VAR-1', quota: 1, price: 135000 }];
  const orders = [];
  const orderItems = [];

  function attemptSerializedCheckout(orderId) {
    const availMap = calculateVariantAvailableQuota(variants, orders, orderItems, STATUS_HOLDS_QUOTA);
    if (availMap['VAR-1'].available < 1) {
      return { ok: false, code: 'QUOTA_EXCEEDED' };
    }
    orders.push({ order_id: orderId, status: 'PENDING_PAYMENT' });
    orderItems.push({ order_id: orderId, variant_id: 'VAR-1', qty: 1 });
    return { ok: true, order_id: orderId };
  }

  const buyerA = attemptSerializedCheckout('ORD-001');
  const buyerB = attemptSerializedCheckout('ORD-002');
  const finalAvail = calculateVariantAvailableQuota(variants, orders, orderItems, STATUS_HOLDS_QUOTA);

  assert.strictEqual(buyerA.ok, true);
  assert.strictEqual(buyerB.ok, false);
  assert.strictEqual(buyerB.code, 'QUOTA_EXCEEDED');
  assert.strictEqual(finalAvail['VAR-1'].available, 0);
});

test('Quota release when order transitions to EXPIRED, CANCELLED, or REFUNDED', () => {
  const variants = [{ variant_id: 'VAR-1', quota: 2 }];
  const orders = [
    { order_id: 'ORD-1', status: 'PENDING_PAYMENT' },
    { order_id: 'ORD-2', status: 'EXPIRED' },
    { order_id: 'ORD-3', status: 'CANCELLED' }
  ];
  const orderItems = [
    { order_id: 'ORD-1', variant_id: 'VAR-1', qty: 1 },
    { order_id: 'ORD-2', variant_id: 'VAR-1', qty: 1 },
    { order_id: 'ORD-3', variant_id: 'VAR-1', qty: 1 }
  ];
  const avail = calculateVariantAvailableQuota(variants, orders, orderItems, STATUS_HOLDS_QUOTA);
  assert.strictEqual(avail['VAR-1'].held_qty, 1);
  assert.strictEqual(avail['VAR-1'].available, 1);
});

test('Unique code allocation 1..999 avoids collision and throws UNIQUE_CODE_EXHAUSTED when full', () => {
  const first = allocateUniqueOrderCode(150000, [], 1, 999);
  assert.strictEqual(first.unique_code, 1);
  assert.strictEqual(first.expected_amount, 150001);

  const second = allocateUniqueOrderCode(150000, [150001, 150002], 1, 999);
  assert.strictEqual(second.unique_code, 3);
  assert.strictEqual(second.expected_amount, 150003);

  const allTaken = [];
  for (let i = 1; i <= 999; i++) allTaken.push(150000 + i);
  assert.throws(
    () => allocateUniqueOrderCode(150000, allTaken, 1, 999),
    /UNIQUE_CODE_EXHAUSTED/
  );
});

test('generateDynamicQrisPayload sets 010212, Tag 54 expected_amount, and valid CRC-16/CCITT-FALSE', () => {
  const sampleStatic =
    '00020101021126570011ID.DANA.WWW011893600915000000000102150000000000000010303UMI51440014ID.CO.QRIS.WWW0215ID00000000000010303UMI5204839853033605802ID5919OFFICIAL MERCH EVENT6007BANDUNG6105401546304ABCD';
  const dyn = generateDynamicQrisPayload(sampleStatic, 150007);
  assert.ok(dyn.includes('010212'), 'Point of Initiation must be dynamic (010212)');
  assert.ok(dyn.includes('54061500075802ID'), 'Tag 54 must lock exact 150007 before 5802ID');
  assert.strictEqual(dyn.slice(-4), computeCrc16Ccitt(dyn.slice(0, -4)));
});

test('validateCheckoutPayload enforces PO window, WA/email/consent, pickup address, and server-side prices', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  const campaign = {
    status: 'ACTIVE',
    start_at: '2026-11-30T00:00:00Z',
    end_at: '2026-12-10T00:00:00Z'
  };
  const zonesById = {
    'ZON-01': { zone_id: 'ZON-01', pickup_flag: false, flat_fee: 15000, is_active: true },
    'ZON-04': { zone_id: 'ZON-04', pickup_flag: true, flat_fee: 0, is_active: true }
  };
  const variantsById = {
    'VAR-1': { variant_id: 'VAR-1', price: 135000 }
  };

  assert.strictEqual(
    validateCheckoutPayload(
      { customer: { full_name: 'Rina', whatsapp: '081234567890', email: 'rina@upi.edu', address: 'Jl Setiabudhi 229' }, zone_id: 'ZON-01', items: [{ variant_id: 'VAR-1', qty: 1 }], consent_pdp: false },
      campaign, zonesById, variantsById, now
    ).ok,
    false
  );

  assert.strictEqual(
    validateCheckoutPayload(
      { customer: { full_name: 'Rina', whatsapp: '12345', email: 'rina@upi.edu', address: 'Jl Setiabudhi 229' }, zone_id: 'ZON-01', items: [{ variant_id: 'VAR-1', qty: 1 }], consent_pdp: true },
      campaign, zonesById, variantsById, now
    ).ok,
    false
  );

  const okPickup = validateCheckoutPayload(
    { customer: { full_name: '=SUM(A1)', whatsapp: '081234567890', email: 'rina@upi.edu', address: '' }, zone_id: 'ZON-04', items: [{ variant_id: 'VAR-1', qty: 2 }], consent_pdp: true },
    campaign, zonesById, variantsById, now
  );
  assert.strictEqual(okPickup.ok, true);
  assert.strictEqual(okPickup.value.subtotal, 270000);
  assert.strictEqual(okPickup.value.shipping_fee, 0);
  assert.strictEqual(okPickup.value.customer.full_name, "'=SUM(A1)");

  const closedPo = validateCheckoutPayload(
    { customer: { full_name: 'Rina', whatsapp: '081234567890', email: 'rina@upi.edu', address: '' }, zone_id: 'ZON-04', items: [{ variant_id: 'VAR-1', qty: 1 }], consent_pdp: true },
    campaign, zonesById, variantsById, new Date('2026-12-20T00:00:00Z')
  );
  assert.strictEqual(closedPo.ok, false);
  assert.ok(closedPo.error.includes('PO_CLOSED'));
});

test('DKIM verification, bank email parser, and 6-branch reconciliation matcher', () => {
  const passRes = verifyDkimHeader(
    'mx.google.com; dkim=pass header.i=@alerts.shopeepay.co.id header.d=shopeepay.co.id',
    'ShopeePay <alerts@shopeepay.co.id>',
    ['shopeepay.co.id', 'seabank.co.id'],
    false
  );
  assert.strictEqual(passRes.valid, true);
  assert.strictEqual(passRes.is_test, false);

  const spoofRes = verifyDkimHeader(
    'mx.google.com; dkim=fail header.d=evil.com',
    'Fake <alerts@evil.com>',
    ['shopeepay.co.id'],
    false
  );
  assert.strictEqual(spoofRes.valid, false);

  const testSenderRes = verifyDkimHeader('', 'tester@gmail.com', ['shopeepay.co.id'], true);
  assert.strictEqual(testSenderRes.valid, true);
  assert.strictEqual(testSenderRes.is_test, true);

  assert.strictEqual(parseBankEmail('Top Up e-Wallet', 'Transfer Dari Budi Jumlah IDR 50.000'), null);
  const parsed = parseBankEmail('Pembayaran QRIS Masuk', 'Transfer Dari SITI AMINAH Jumlah Rp 150.001 pada 2026-12-01T10:15:00Z');
  assert.strictEqual(parsed.amount, 150001);
  assert.strictEqual(parsed.sender_name, 'SITI AMINAH');

  const orders = [
    { order_id: 'ORD-1', expected_amount: 150001, status: 'PENDING_PAYMENT', expires_at: '2026-12-01T11:00:00Z' },
    { order_id: 'ORD-2', expected_amount: 150002, status: 'EXPIRED', expires_at: '2026-12-01T09:00:00Z' },
    { order_id: 'ORD-3', expected_amount: 150003, status: 'PAID', expires_at: '2026-12-01T11:00:00Z' }
  ];

  assert.strictEqual(matchBankMutation({ dkim_valid: false, amount: 150001 }, orders).match_status, 'REJECTED_SPOOF');
  assert.strictEqual(matchBankMutation({ dkim_valid: true, amount: 150001, txn_time: '2026-12-01T10:30:00Z' }, orders).match_status, 'MATCHED');
  assert.strictEqual(matchBankMutation({ dkim_valid: true, amount: 150001, txn_time: '2026-12-01T12:00:00Z' }, orders).match_status, 'LATE_PAYMENT');
  assert.strictEqual(matchBankMutation({ dkim_valid: true, amount: 150002, txn_time: '2026-12-01T10:30:00Z' }, orders).match_status, 'LATE_PAYMENT');
  assert.strictEqual(matchBankMutation({ dkim_valid: true, amount: 150003, txn_time: '2026-12-01T10:30:00Z' }, orders).match_status, 'DUPLICATE_PAYMENT');
  assert.strictEqual(matchBankMutation({ dkim_valid: true, amount: 199999, txn_time: '2026-12-01T10:30:00Z' }, orders).match_status, 'UNMATCHED');
});

test('State machine transitions & formatting/sanitization helpers', () => {
  assert.strictEqual(validateOrderTransition('PENDING_PAYMENT', 'PAID').ok, true);
  assert.strictEqual(validateOrderTransition('PENDING_PAYMENT', 'SHIPPED').ok, false);
  assert.strictEqual(validateOrderTransition('READY', 'PICKED_UP').ok, true);
  assert.strictEqual(validateOrderTransition('CANCELLED', 'PAID').ok, false);
  assert.strictEqual(formatRupiah(150001), 'Rp 150.001');
  assert.strictEqual(sanitizeSpreadsheetFormula('@cmd'), "'@cmd");
  assert.strictEqual(escapeCsvCell('=1+1'), '"\'=1+1"');
  assert.strictEqual(isValidIndonesianWhatsApp('08123456789'), true);
  assert.strictEqual(isValidEmail('buyer@upi.edu'), true);
});

test('ShopeePay Settlement Report CSV parser & H+1 EXPIRED on-time recovery', () => {
  const sampleCsv = [
    'Merchant Host,Partner Merchant ID,Merchant/Store Name,Transaction Type,Merchant Scope,Transaction ID,Reference ID,Parent ID,External Reference ID,Issuer Identifier,Transaction Amount,Fee (MDR),Settlement Amount,Terminal ID,Create Time,Update Time,Adjustment Reason,Entity ID,Fee (Cofunding),Reward Amount,Reward Type,Promo Type,Payment Method,Currency Code,Voucher Promotion Event Name,CwS Payment,Payment Option,Fee (Withdrawal),Fee (Handling)',
    ',,My Merchandise,Payment,OffUs,106308644695608288,936009141upbi5e17984,,936009141upbi5e179841202,93600914,1002,0,1002,A01,2026-12-02 11:30:31,2026-12-02 11:30:31,,24326416,0,,,,QRIS,IDR,,N/A,,,0',
    ',,My Merchandise,Payment,OffUs,168856470969410701,93600008612428744964,,936000086124287449641202,93600008,501,0,501,A01,2026-12-02 13:28:45,2026-12-02 13:28:45,,24326416,0,,,,QRIS,IDR,,N/A,,,0',
    ',,My Merchandise,Withdrawal,,1001796185971324326416809492,,,,ShopeePay,0,0,6003,,2026-12-02 11:32:51,2026-12-02 11:32:51,,24326416,0,,,,,IDR,,,,0,'
  ].join('\n');

  const res = parseShopeePaySettlementCsv(sampleCsv);
  assert.strictEqual(res.is_settlement_csv, true);
  assert.strictEqual(res.payments.length, 2);
  assert.strictEqual(res.skipped_non_payment, 1);
  assert.strictEqual(res.payments[0].amount, 1002);
  assert.strictEqual(res.payments[0].txn_id, '106308644695608288');
  assert.strictEqual(res.payments[0].txn_time, '2026-12-02T11:30:31+07:00');
  assert.ok(res.payments[0].sender_name.includes('GoPay'));
  assert.ok(res.payments[1].sender_name.includes('Mandiri'));
  assert.strictEqual(resolveQrisIssuerName('93600915'), 'QRIS DANA (93600915)');

  // DKIM allowlist for real ShopeePay sender domain (header.i=@mg.airpay.co.id & @airpay.co.id)
  const dkimMg = verifyDkimHeader(
    'mx.google.com; dkim=pass header.i=@mg.airpay.co.id header.s=smtp3 header.b=TestSig',
    'ShopeePay <reports@wallet.airpay.co.id>',
    ['airpay.co.id', 'shopeepay.co.id'],
    false
  );
  assert.strictEqual(dkimMg.valid, true);
  assert.strictEqual(dkimMg.domain, 'mg.airpay.co.id');

  const dkimAirpay = verifyDkimHeader(
    'mx.google.com; dkim=pass header.i=@airpay.co.id header.s=s1 header.b=VdgtqYjc',
    'ShopeePay <reports@wallet.airpay.co.id>',
    ['airpay.co.id', 'shopeepay.co.id'],
    false
  );
  assert.strictEqual(dkimAirpay.valid, true);
  assert.strictEqual(dkimAirpay.domain, 'airpay.co.id');

  // H+1 settlement arrives after order expired, but Create Time was within 60-min window -> MATCHED (recovered)
  const h1Orders = [{
    order_id: 'ORD-H1',
    expected_amount: 1002,
    status: 'EXPIRED',
    created_at: '2026-12-02T11:20:00+07:00',
    expires_at: '2026-12-02T12:20:00+07:00'
  }];
  const h1Match = matchBankMutation({ dkim_valid: true, amount: 1002, txn_time: '2026-12-02T11:30:31+07:00' }, h1Orders);
  assert.strictEqual(h1Match.match_status, 'MATCHED');
  assert.strictEqual(h1Match.recovered_from_expired, true);
  assert.strictEqual(h1Match.order_id, 'ORD-H1');

  // Truly late payment (paid after expires_at) stays LATE_PAYMENT
  const lateMatch = matchBankMutation({ dkim_valid: true, amount: 1002, txn_time: '2026-12-02T13:00:00+07:00' }, h1Orders);
  assert.strictEqual(lateMatch.match_status, 'LATE_PAYMENT');
});

test('Star Schema ETL & BI KPIs reconcile 100% with OLTP without multi-item double counting', () => {
  const mart = buildStarSchemaDataMart({
    products: [
      { product_id: 'PRD-1', name: 'Kaos Merch' },
      { product_id: 'PRD-2', name: 'Sticker Pack' }
    ],
    variants: [
      { variant_id: 'VAR-1', product_id: 'PRD-1', sku: 'KAOS-L', size: 'L', color: 'Navy', price: 100000, quota: 10 },
      { variant_id: 'VAR-2', product_id: 'PRD-2', sku: 'STK-ALL', size: 'All', color: 'Mix', price: 25000, quota: 20 }
    ],
    zones: [
      { zone_id: 'ZON-1', zone_name: 'Jabodetabek', pickup_flag: false, flat_fee: 15000 },
      { zone_id: 'ZON-2', zone_name: 'Ambil di Event', pickup_flag: true, flat_fee: 0 }
    ],
    orders: [
      {
        order_id: 'ORD-1', zone_id: 'ZON-1', subtotal: 125000, shipping_fee: 15000, unique_code: 12,
        expected_amount: 140012, status: 'COMPLETED',
        created_at: '2026-12-02T03:00:00.000Z', paid_at: '2026-12-02T03:45:00.000Z'
      },
      {
        order_id: 'ORD-2', zone_id: 'ZON-2', subtotal: 25000, shipping_fee: 0, unique_code: 3,
        expected_amount: 25003, status: 'EXPIRED',
        created_at: '2026-12-03T04:00:00.000Z', paid_at: ''
      }
    ],
    orderItems: [
      { order_item_id: 'ITM-1', order_id: 'ORD-1', variant_id: 'VAR-1', qty: 1, unit_price: 100000, line_total: 100000 },
      { order_item_id: 'ITM-2', order_id: 'ORD-1', variant_id: 'VAR-2', qty: 1, unit_price: 25000, line_total: 25000 },
      { order_item_id: 'ITM-3', order_id: 'ORD-2', variant_id: 'VAR-2', qty: 1, unit_price: 25000, line_total: 25000 }
    ],
    mutations: [
      { mutation_id: 'MUT-1', order_id: 'ORD-1', match_status: 'MATCHED', sender_name: 'QRIS GoPay (93600914) [TXN:1]', matched_by: 'SYSTEM_MAIL' }
    ]
  });

  assert.strictEqual(mart.reconciliation.balanced, true);
  assert.strictEqual(mart.reconciliation.oltp_paid_revenue, 140012);
  assert.strictEqual(mart.reconciliation.olap_paid_revenue, 140012);
  assert.strictEqual(mart.fact_order_sales.length, 3);
  assert.strictEqual(mart.dim_date.length, 2);
  assert.strictEqual(mart.dim_payment_channel.length, 2);

  const bi = computeBiMetrics(mart);
  assert.strictEqual(bi.kpis.total_orders, 2);
  assert.strictEqual(bi.kpis.paid_orders, 1);
  assert.strictEqual(bi.kpis.conversion_rate_pct, 50);
  assert.strictEqual(bi.kpis.total_expected_revenue, 140012);
  assert.strictEqual(bi.kpis.aov, 140012);
  assert.strictEqual(bi.kpis.avg_payment_lag_minutes, 45);
  assert.strictEqual(bi.channel_breakdown[0].issuer_name, 'QRIS GoPay (93600914)');
  assert.strictEqual(bi.channel_breakdown[0].verification_mode, 'AUTO_DKIM_CSV');
});

console.log(`\nSummary: ${passed} Passed, ${failed} Failed`);
if (failed > 0) process.exit(1);
