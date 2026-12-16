/**
 * integration.test.js
 * Full GAS V8 VM integration harness verifying AC-01..AC-16, DQ-01..DQ-08,
 * Google OAuth fail-closed, DKIM pipeline, 60-min expiry, and runSelfTests().
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const GAS_DIR = path.join(ROOT, 'apps-script');

function createHarness(opts = {}) {
  const sheets = {};
  const props = {
    GOOGLE_CLIENT_ID: 'client-id-po.apps.googleusercontent.com',
    ADMIN_EMAILS: 'bendahara@merch.upi.edu',
    TOKEN_PEPPER: 'test_pepper_32_bytes_secret_key_1234',
    QRIS_STATIC_PAYLOAD:
      '00020101021126570011ID.DANA.WWW011893600915000000000102150000000000000010303UMI51440014ID.CO.QRIS.WWW0215ID00000000000010303UMI5204839853033605802ID5919OFFICIAL MERCH EVENT6007BANDUNG6105401546304ABCD',
    ALLOWED_EMAIL_DOMAINS: 'airpay.co.id,shopeepay.co.id,seabank.co.id',
    ALLOW_TEST_SENDER: 'false',
    ALLOW_MOCK_AUTH: 'false',
    ...(opts.props || {})
  };
  const scriptCache = {};
  const userCache = {};
  const oauthDirectory = {};
  const gmailThreads = [];
  const sentEmails = [];

  function makeSheet(name) {
    const rows = [];
    return {
      getName: () => name,
      getLastRow: () => rows.length,
      getLastColumn: () => rows.reduce((m, r) => Math.max(m, r.length), 0),
      setFrozenRows: () => {},
      clearContents: () => { rows.length = 0; },
      getDataRange: () => ({ getValues: () => rows.map((r) => [...r]) }),
      getRange: (sr, sc, nr = 1, nc = 1) => ({
        getValues: () => {
          const out = [];
          for (let r = 0; r < nr; r++) {
            const src = rows[sr - 1 + r] || [];
            const line = [];
            for (let c = 0; c < nc; c++) line.push(src[sc - 1 + c] === undefined ? '' : src[sc - 1 + c]);
            out.push(line);
          }
          return out;
        },
        setValue: (val) => {
          while (rows.length < sr) rows.push([]);
          while (rows[sr - 1].length < sc) rows[sr - 1].push('');
          rows[sr - 1][sc - 1] = val;
        },
        setValues: (mat) => {
          for (let r = 0; r < mat.length; r++) {
            const tr = sr - 1 + r;
            while (rows.length <= tr) rows.push([]);
            for (let c = 0; c < mat[r].length; c++) {
              const tc = sc - 1 + c;
              while (rows[tr].length <= tc) rows[tr].push('');
              rows[tr][tc] = mat[r][c];
            }
          }
        }
      }),
      _rows: rows
    };
  }

  const ss = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => {
      sheets[n] = makeSheet(n);
      return sheets[n];
    }
  };

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    encodeURIComponent,
    Logger: { log: () => {} },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      flush: () => {}
    },
    LockService: {
      getScriptLock: () => ({ waitLock: () => {}, tryLock: () => true, releaseLock: () => {} })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props[k] !== undefined ? props[k] : null),
        setProperty: (k, v) => { props[k] = String(v); }
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => scriptCache[k] || null,
        put: (k, v) => { scriptCache[k] = String(v); },
        remove: (k) => { delete scriptCache[k]; }
      }),
      getUserCache: () => ({
        get: (k) => userCache[k] || null,
        put: (k, v) => { userCache[k] = String(v); }
      })
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt) => ({ setMimeType: () => ({ getContent: () => txt }) })
    },
    Utilities: {
      Charset: { UTF_8: 'utf8' },
      DigestAlgorithm: { SHA_256: 'sha256' },
      getUuid: () => crypto.randomUUID(),
      computeDigest: (alg, str) => {
        const buf = crypto.createHash('sha256').update(String(str), 'utf8').digest();
        return Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
      }
    },
    UrlFetchApp: {
      fetch: (url) => {
        const token = decodeURIComponent(url.split('id_token=')[1] || '');
        const prof = oauthDirectory[token];
        if (!prof) return { getResponseCode: () => 401, getContentText: () => '{}' };
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify(prof) };
      }
    },
    GmailApp: {
      search: () => gmailThreads
    },
    MailApp: {
      sendEmail: (opts) => { sentEmails.push(opts); }
    }
  };

  vm.createContext(sandbox);
  const files = ['Setup.gs', 'Logic.gs', 'Auth.gs', 'AuditLog.gs', 'Catalog.gs', 'Orders.gs', 'MailIngest.gs', 'Reconcile.gs', 'Fulfillment.gs', 'Reports.gs', 'Warehouse.gs', 'Code.gs', 'Tests.gs'];
  files.forEach((f) => {
    const code = fs.readFileSync(path.join(GAS_DIR, f), 'utf8');
    vm.runInContext(code, sandbox, { filename: f });
  });

  sandbox.setupPreOrderSheets();

  return {
    sandbox,
    ss,
    sheets,
    props,
    sentEmails,
    registerOAuth: (tok, profile) => {
      oauthDirectory[tok] = { aud: props.GOOGLE_CLIENT_ID, email_verified: 'true', ...profile };
    },
    pushEmail: (msg) => {
      gmailThreads.push({
        getMessages: () => [{
          getId: () => msg.messageId,
          getHeader: (h) => msg.headers[h] || '',
          getFrom: () => msg.headers.From || '',
          getSubject: () => msg.subject || '',
          getPlainBody: () => msg.body || '',
          getBody: () => msg.body || '',
          getAttachments: () => (msg.attachments || []).map((a) => ({
            getName: () => a.name,
            getDataAsString: () => a.content
          })),
          getDate: () => msg.date || new Date()
        }]
      });
    },
    get: (params) => JSON.parse(sandbox.doGet({ parameter: params }).getContent()),
    post: (body) => JSON.parse(sandbox.doPost({ parameter: {}, postData: { contents: JSON.stringify(body) } }).getContent())
  };
}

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

console.log('Running PreOrderMerchApp Integration Tests (AC-01..AC-16 & DQ-01..DQ-08)...\n');

test('AC-01..AC-08: Catalog bundle, race overselling, unique code, anti-IDOR, snapshot price, and buyer cancel', () => {
  const h = createHarness();
  h.registerOAuth('tok_admin', { sub: 'adm', email: 'bendahara@merch.upi.edu', name: 'Bendahara' });

  // AC-04 / Security: GET must reject token query strings
  assert.strictEqual(h.get({ action: 'get_catalog_bundle', token: 'leak' }).status, 'error');

  // Reduce VAR-004 quota to 1 for race test
  const vSet = h.post({
    action: 'admin_save_product_variant',
    id_token: 'tok_admin',
    mode: 'update_variant',
    data: { variant_id: 'VAR-004', price: 135000, quota: 1 }
  });
  assert.strictEqual(vSet.status, 'ok');

  const bundleBefore = h.get({ action: 'get_catalog_bundle' });
  assert.strictEqual(bundleBefore.payment_window_minutes, 1440);

  // AC-01 & AC-02: Buyer 1 succeeds on last stock, Buyer 2 rejected QUOTA_EXCEEDED
  const ord1 = h.post({
    action: 'create_order',
    customer: { full_name: 'Buyer Satu', whatsapp: '081234567890', email: 'b1@upi.edu', address: 'Jl Setiabudhi 229 Bandung' },
    zone_id: 'ZON-01',
    items: [{ variant_id: 'VAR-004', qty: 1 }],
    consent_pdp: true
  });
  assert.strictEqual(ord1.status, 'ok');
  assert.strictEqual(ord1.unique_code, 1);
  assert.strictEqual(ord1.expected_amount, 150001);
  assert.ok(ord1.qris.qris_payload.includes('54061500015802ID'));

  const ord2Fail = h.post({
    action: 'create_order',
    customer: { full_name: 'Buyer Dua', whatsapp: '081234567891', email: 'b2@upi.edu', address: 'Jl Setiabudhi 230 Bandung' },
    zone_id: 'ZON-01',
    items: [{ variant_id: 'VAR-004', qty: 1 }],
    consent_pdp: true
  });
  assert.strictEqual(ord2Fail.status, 'error');
  assert.ok(ord2Fail.message.includes('QUOTA_EXCEEDED'));

  // AC-06: Price change after checkout does not mutate ord1 snapshot unit_price
  h.post({ action: 'admin_save_product_variant', id_token: 'tok_admin', mode: 'update_variant', data: { variant_id: 'VAR-004', price: 200000, quota: 1 } });

  // AC-07: Wrong token blocked, valid token succeeds
  assert.strictEqual(h.post({ action: 'get_order_status', order_id: ord1.order_id, token: 'wrong_tok' }).status, 'error');
  const ownStatus = h.post({ action: 'get_order_status', order_id: ord1.order_id, token: ord1.token });
  assert.strictEqual(ownStatus.status, 'ok');
  assert.strictEqual(ownStatus.items[0].unit_price, 135000);

  // AC-08: Buyer cancels order and quota returns to 1
  const cancelled = h.post({ action: 'cancel_order', order_id: ord1.order_id, token: ord1.token });
  assert.strictEqual(cancelled.status, 'ok');
  assert.strictEqual(cancelled.order_status, 'CANCELLED');
  const bundleAfter = h.get({ action: 'get_catalog_bundle' });
  const var4After = bundleAfter.variants.find((v) => v.variant_id === 'VAR-004');
  assert.strictEqual(var4After.available, 1);
});

test('AC-09..AC-16: Gmail + DKIM ingest, idempotency, spoof block, expiry, late/dup/unmatched, fulfillment, CSV & DQ', () => {
  const h = createHarness();
  h.registerOAuth('tok_admin', { sub: 'adm', email: 'bendahara@merch.upi.edu', name: 'Bendahara' });
  h.registerOAuth('tok_user', { sub: 'usr', email: 'intruder@upi.edu', name: 'NonAdmin' });

  // Admin RBAC fail-closed check
  assert.strictEqual(h.post({ action: 'admin_dashboard_summary', id_token: 'tok_user' }).status, 'error');

  // Create 2 active orders with same base nominal -> unique_code 1 and 2
  const ordA = h.post({
    action: 'create_order',
    customer: { full_name: 'Andi', whatsapp: '081200000001', email: 'andi@upi.edu', address: 'Ambil di Event' },
    zone_id: 'ZON-04',
    items: [{ variant_id: 'VAR-008', qty: 1 }],
    consent_pdp: true
  });
  const ordB = h.post({
    action: 'create_order',
    customer: { full_name: 'Budi', whatsapp: '081200000002', email: 'budi@upi.edu', address: 'Ambil di Event' },
    zone_id: 'ZON-04',
    items: [{ variant_id: 'VAR-008', qty: 1 }],
    consent_pdp: true
  });
  assert.strictEqual(ordA.expected_amount, 75001);
  assert.strictEqual(ordB.expected_amount, 75002);

  // AC-11: Spoofed email (dkim=fail) must be REJECTED_SPOOF
  h.pushEmail({
    messageId: '<spoof-1@evil.com>',
    headers: { From: 'alerts@evil.com', 'Authentication-Results': 'mx.google.com; dkim=fail header.d=evil.com' },
    subject: 'Pembayaran QRIS Masuk',
    body: 'Nominal Rp 75.001'
  });

  // AC-09: Valid DKIM email for ordA
  h.pushEmail({
    messageId: '<valid-1@shopeepay.co.id>',
    headers: { From: 'ShopeePay <alerts@shopeepay.co.id>', 'Authentication-Results': 'mx.google.com; dkim=pass header.d=shopeepay.co.id' },
    subject: 'Notifikasi QRIS Masuk',
    body: 'Transfer Dari ANDI Jumlah Rp 75.001 pada ' + new Date().toISOString()
  });

  // AC-14: Duplicate payment on ordA + Unmatched wrong nominal
  h.pushEmail({
    messageId: '<dup-1@shopeepay.co.id>',
    headers: { From: 'ShopeePay <alerts@shopeepay.co.id>', 'Authentication-Results': 'mx.google.com; dkim=pass header.d=shopeepay.co.id' },
    subject: 'Notifikasi QRIS Masuk',
    body: 'Transfer Dari ANDI Jumlah Rp 75.001 pada ' + new Date().toISOString()
  });
  h.pushEmail({
    messageId: '<unmatch-1@shopeepay.co.id>',
    headers: { From: 'ShopeePay <alerts@shopeepay.co.id>', 'Authentication-Results': 'mx.google.com; dkim=pass header.d=shopeepay.co.id' },
    subject: 'Notifikasi QRIS Masuk',
    body: 'Transfer Dari UNKNOWN Jumlah Rp 88.888 pada ' + new Date().toISOString()
  });

  const sync1 = h.post({ action: 'admin_sync_emails', id_token: 'tok_admin' });
  assert.strictEqual(sync1.status, 'ok');
  assert.strictEqual(sync1.emails_ingested, 4);
  assert.strictEqual(sync1.reconcile.matched, 1);

  // AC-10: Idempotent re-sync must skip all 4 existing message_ids
  const sync2 = h.post({ action: 'admin_sync_emails', id_token: 'tok_admin' });
  assert.strictEqual(sync2.emails_ingested, 0);
  assert.strictEqual(sync2.duplicates_skipped, 4);

  // QRIS must now be wiped (null) on PAID order ordA
  const ordAStatus = h.post({ action: 'get_order_status', order_id: ordA.order_id, token: ordA.token });
  assert.strictEqual(ordAStatus.order.status, 'PAID');
  assert.strictEqual(ordAStatus.qris, null);

  // AC-12 & AC-13: Force ordB expired, run expirePendingOrders, then ingest late payment & manual match
  const oRows = h.sheets.ORDERS._rows;
  for (let r = 1; r < oRows.length; r++) {
    if (oRows[r][0] === ordB.order_id) oRows[r][10] = new Date(Date.now() - 120000).toISOString();
  }
  const expJob = h.sandbox.expirePendingOrders();
  assert.strictEqual(expJob.expired_count, 1);

  h.pushEmail({
    messageId: '<late-1@shopeepay.co.id>',
    headers: { From: 'ShopeePay <alerts@shopeepay.co.id>', 'Authentication-Results': 'mx.google.com; dkim=pass header.d=shopeepay.co.id' },
    subject: 'Notifikasi QRIS Masuk',
    body: 'Transfer Dari BUDI Jumlah Rp 75.002 pada ' + new Date().toISOString()
  });
  h.post({ action: 'admin_sync_emails', id_token: 'tok_admin' });

  const muts = h.post({ action: 'admin_list_mutations', id_token: 'tok_admin', status_filter: 'LATE_PAYMENT' });
  assert.strictEqual(muts.items.length, 1);

  // Manual match EXPIRED -> PAID with mandatory reason
  assert.strictEqual(
    h.post({ action: 'admin_manual_match', id_token: 'tok_admin', mutation_id: muts.items[0].mutation_id, order_id: ordB.order_id, reason: '' }).status,
    'error'
  );
  const mmOk = h.post({
    action: 'admin_manual_match',
    id_token: 'tok_admin',
    mutation_id: muts.items[0].mutation_id,
    order_id: ordB.order_id,
    reason: 'Kuota masih tersedia dan dana terverifikasi'
  });
  assert.strictEqual(mmOk.status, 'ok');

  // AC-15: Fulfillment transitions & invalid jump rejection
  assert.strictEqual(
    h.post({ action: 'admin_update_fulfillment', id_token: 'tok_admin', order_id: ordA.order_id, next_status: 'SHIPPED', courier: 'JNE', tracking_no: '123' }).status,
    'error'
  );
  assert.strictEqual(h.post({ action: 'admin_update_fulfillment', id_token: 'tok_admin', order_id: ordA.order_id, next_status: 'IN_PRODUCTION' }).status, 'ok');
  assert.strictEqual(h.post({ action: 'admin_update_fulfillment', id_token: 'tok_admin', order_id: ordA.order_id, next_status: 'READY' }).status, 'ok');
  assert.strictEqual(h.post({ action: 'admin_update_fulfillment', id_token: 'tok_admin', order_id: ordA.order_id, next_status: 'PICKED_UP' }).status, 'ok');

  // Reports & Data Quality Audit (DQ-01..DQ-08 all PASS)
  const rep = h.post({ action: 'admin_get_reports', id_token: 'tok_admin', report_type: 'all' });
  assert.strictEqual(rep.status, 'ok');
  assert.strictEqual(rep.reconciliation.paid_orders_count, 2);
  rep.data_quality.forEach((dq) => assert.strictEqual(dq.pass, true, `DQ failed: ${dq.id}`));

  // GAS internal runSelfTests
  const selfRes = h.sandbox.runSelfTests();
  assert.strictEqual(selfRes.status, 'ok');
  assert.strictEqual(selfRes.failed, 0);
});

test('ShopeePay Settlement Report CSV attachment ingest, H+1 EXPIRED->PAID recovery, Withdrawal skip & TXN dedup', () => {
  const h = createHarness();
  h.registerOAuth('tok_admin', { sub: 'adm', email: 'bendahara@merch.upi.edu', name: 'Bendahara' });

  const ord = h.post({
    action: 'create_order',
    customer: { full_name: 'Raka', whatsapp: '081200000099', email: 'raka@upi.edu', address: 'Ambil di Event' },
    zone_id: 'ZON-04',
    items: [{ variant_id: 'VAR-009', qty: 1 }],
    consent_pdp: true
  });
  assert.strictEqual(ord.status, 'ok');
  assert.strictEqual(ord.expected_amount, 25001);

  // Simulate order created yesterday and already marked EXPIRED before H+1 email arrived
  const ordersSheet = h.sheets.ORDERS;
  const oHeader = ordersSheet._rows[0];
  const createdIdx = oHeader.indexOf('created_at');
  const expIdx = oHeader.indexOf('expires_at');
  const statusIdx = oHeader.indexOf('status');
  ordersSheet._rows[1][createdIdx] = '2026-12-02T11:20:00+07:00';
  ordersSheet._rows[1][expIdx] = '2026-12-02T12:20:00+07:00';
  ordersSheet._rows[1][statusIdx] = 'EXPIRED';

  const csv2Dec = [
    'Merchant Host,Partner Merchant ID,Merchant/Store Name,Transaction Type,Merchant Scope,Transaction ID,Reference ID,Parent ID,External Reference ID,Issuer Identifier,Transaction Amount,Fee (MDR),Settlement Amount,Terminal ID,Create Time,Update Time,Adjustment Reason,Entity ID,Fee (Cofunding),Reward Amount,Reward Type,Promo Type,Payment Method,Currency Code,Voucher Promotion Event Name,CwS Payment,Payment Option,Fee (Withdrawal),Fee (Handling)',
    ',,My Merchandise,Payment,OffUs,106308644695608288,ref1,,ext1,93600914,25001,0,25001,A01,2026-12-02 11:30:31,2026-12-02 11:30:31,,24326416,0,,,,QRIS,IDR,,N/A,,,0',
    ',,My Merchandise,Withdrawal,,1001796185971324326416809492,,,,ShopeePay,0,0,25001,,2026-12-02 11:32:51,2026-12-02 11:32:51,,24326416,0,,,,,IDR,,,,0,'
  ].join('\n');

  // Push 2 copies of the same settlement CSV (different Message-IDs, identical Transaction ID) + 1 withdrawal-only CSV
  h.pushEmail({
    messageId: '<sp-settle-1@wallet.airpay.co.id>',
    headers: { From: 'ShopeePay <reports@wallet.airpay.co.id>', 'Authentication-Results': 'mx.google.com; dkim=pass header.d=wallet.airpay.co.id' },
    subject: 'ShopeePay Settlement Report [My Merchandise] 2026-12-02 - Part 1/1',
    body: '',
    attachments: [{ name: 'settlement_report_My Merchandise_2026-12-02_part_1_of_1.csv', content: csv2Dec }]
  });
  h.pushEmail({
    messageId: '<sp-settle-2@wallet.airpay.co.id>',
    headers: { From: 'ShopeePay <reports@wallet.airpay.co.id>', 'Authentication-Results': 'mx.google.com; dkim=pass header.d=wallet.airpay.co.id' },
    subject: 'ShopeePay Settlement Report [My Merchandise ] 2026-12-02 - Part 1/1',
    body: '',
    attachments: [{ name: 'settlement_report_My Merchandise _2026-12-02_part_1_of_1.csv', content: csv2Dec }]
  });
  h.pushEmail({
    messageId: '<sp-settle-wd-only@wallet.airpay.co.id>',
    headers: { From: 'ShopeePay <reports@wallet.airpay.co.id>', 'Authentication-Results': 'mx.google.com; dkim=pass header.d=wallet.airpay.co.id' },
    subject: 'ShopeePay Settlement Report [My Merchandise] 2026-12-03 - Part 1/1',
    body: '',
    attachments: [{
      name: 'settlement_report_My Merchandise_2026-12-03_part_1_of_1.csv',
      content: 'Transaction Type,Transaction ID,Issuer Identifier,Transaction Amount,Create Time\nWithdrawal,1001796267,ShopeePay,0,2026-12-03 10:06:46'
    }]
  });

  const syncRes = h.post({ action: 'admin_sync_emails', id_token: 'tok_admin' });
  assert.strictEqual(syncRes.status, 'ok');
  assert.strictEqual(syncRes.emails_ingested, 3);
  assert.strictEqual(syncRes.reconcile.matched, 1);
  assert.strictEqual(syncRes.reconcile.anomalies, 0);

  // Order must be auto-recovered EXPIRED -> PAID and only 1 mutation row created (duplicate TXN ID & withdrawals skipped)
  const ordStatus = h.post({ action: 'get_order_status', order_id: ord.order_id, token: ord.token });
  assert.strictEqual(ordStatus.order.status, 'PAID');
  assert.strictEqual(h.sheets.BANK_MUTATIONS._rows.length, 2); // header + 1 payment row
});

test('Buyer "Sudah Bayar" notifies admin (rate-limited) & status transitions notify buyer email', () => {
  const h = createHarness();
  h.registerOAuth('tok_admin', { sub: 'adm', email: 'bendahara@merch.upi.edu', name: 'Bendahara' });

  const ord = h.post({
    action: 'create_order',
    customer: { full_name: 'Sinta', whatsapp: '081233445566', email: 'sinta@upi.edu', address: 'Ambil di Event' },
    zone_id: 'ZON-04',
    items: [{ variant_id: 'VAR-009', qty: 1 }],
    consent_pdp: true
  });
  assert.strictEqual(ord.status, 'ok');

  // Buyer clicks "Sudah Bayar" -> sends 1 email to ADMIN_EMAILS; 2nd click rate-limited
  const claim1 = h.post({ action: 'notify_order_paid', order_id: ord.order_id, token: ord.token });
  assert.strictEqual(claim1.status, 'ok');
  assert.strictEqual(claim1.notified, true);
  assert.strictEqual(h.sentEmails.length, 1);
  assert.strictEqual(h.sentEmails[0].to, 'bendahara@merch.upi.edu');
  assert.ok(h.sentEmails[0].subject.includes(ord.order_id));

  const claim2 = h.post({ action: 'notify_order_paid', order_id: ord.order_id, token: ord.token });
  assert.strictEqual(claim2.status, 'ok');
  assert.strictEqual(claim2.already_notified, true);
  assert.strictEqual(h.sentEmails.length, 1);

  // Admin transitions status -> each change sends email to buyer sinta@upi.edu
  const transitions = [
    { next_status: 'PAID', reason: 'Cek mutasi QRIS masuk' },
    { next_status: 'IN_PRODUCTION' },
    { next_status: 'READY' },
    { next_status: 'PICKED_UP' },
    { next_status: 'COMPLETED' }
  ];
  transitions.forEach((tr) => {
    const res = h.post({ action: 'admin_update_fulfillment', id_token: 'tok_admin', order_id: ord.order_id, ...tr });
    assert.strictEqual(res.status, 'ok');
    assert.strictEqual(res.buyer_notified, true);
  });

  const buyerEmails = h.sentEmails.filter((e) => e.to === 'sinta@upi.edu');
  assert.strictEqual(buyerEmails.length, 5);
  assert.ok(buyerEmails[0].subject.includes('PAID') || buyerEmails[0].subject.includes('Pembayaran Terkonfirmasi'));
  assert.ok(buyerEmails[4].subject.includes('Selesai'));
});

test('DW & BI: Star Schema ETL refresh, idempotency, OLTP-vs-OLAP balance, and Admin BI endpoint', () => {
  const h = createHarness();
  h.registerOAuth('tok_admin', { sub: 'adm', email: 'bendahara@merch.upi.edu', name: 'Bendahara' });

  // Auth fail-closed check
  assert.strictEqual(h.post({ action: 'admin_run_etl', id_token: 'bad_tok' }).status, 'error');
  assert.strictEqual(h.post({ action: 'admin_bi_dashboard', id_token: 'bad_tok' }).status, 'error');

  // Create 2 orders: 1 multi-item paid via admin, 1 pending
  const ord1 = h.post({
    action: 'create_order',
    customer: { full_name: 'Nadia', whatsapp: '081200001111', email: 'nadia@upi.edu', address: 'Jl. Setiabudhi No. 229, Bandung' },
    zone_id: 'ZON-01',
    items: [{ variant_id: 'VAR-001', qty: 1 }, { variant_id: 'VAR-009', qty: 2 }],
    consent_pdp: true
  });
  const ord2 = h.post({
    action: 'create_order',
    customer: { full_name: 'Rafi', whatsapp: '081200002222', email: 'rafi@upi.edu', address: 'Ambil di Event' },
    zone_id: 'ZON-04',
    items: [{ variant_id: 'VAR-009', qty: 1 }],
    consent_pdp: true
  });
  assert.strictEqual(ord1.status, 'ok');
  assert.strictEqual(ord2.status, 'ok');

  const payRes = h.post({
    action: 'admin_update_fulfillment',
    id_token: 'tok_admin',
    order_id: ord1.order_id,
    next_status: 'PAID',
    reason: 'Verifikasi manual bendahara'
  });
  assert.strictEqual(payRes.status, 'ok');

  // Run ETL twice to verify idempotency (no duplicate fact rows)
  const etl1 = h.post({ action: 'admin_run_etl', id_token: 'tok_admin' });
  assert.strictEqual(etl1.status, 'ok');
  assert.strictEqual(etl1.reconciliation.balanced, true);
  assert.strictEqual(etl1.row_counts.fact_order_sales, 3);
  assert.strictEqual(etl1.reconciliation.olap_paid_revenue, ord1.expected_amount);

  const etl2 = h.post({ action: 'admin_run_etl', id_token: 'tok_admin' });
  assert.strictEqual(etl2.status, 'ok');
  assert.strictEqual(etl2.row_counts.fact_order_sales, 3);

  // Query BI Dashboard strictly from Star Schema sheets
  const bi = h.post({ action: 'admin_bi_dashboard', id_token: 'tok_admin' });
  assert.strictEqual(bi.status, 'ok');
  assert.ok(bi.last_etl_at);
  assert.strictEqual(bi.kpis.total_orders, 2);
  assert.strictEqual(bi.kpis.paid_orders, 1);
  assert.strictEqual(bi.kpis.conversion_rate_pct, 50);
  assert.strictEqual(bi.kpis.total_expected_revenue, ord1.expected_amount);
  assert.strictEqual(bi.kpis.total_qty_sold, 3);
  assert.strictEqual(bi.channel_breakdown.length, 1);
  assert.strictEqual(bi.channel_breakdown[0].verification_mode, 'MANUAL_ADMIN');
  assert.strictEqual(bi.zone_breakdown.length, 1);
  assert.strictEqual(bi.zone_breakdown[0].zone_name, 'Jabodetabek');

  // Verify ETL_REFRESH logged in AUDIT_LOG
  const etlLogs = h.sheets.AUDIT_LOG._rows.filter((r) => r[2] === 'ETL_REFRESH');
  assert.ok(etlLogs.length >= 2);
});

console.log(`\nSummary: ${passed} Passed, ${failed} Failed`);
if (failed > 0) process.exit(1);
