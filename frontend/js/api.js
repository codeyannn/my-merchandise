/**
 * api.js
 * CORS-safe API client (GET public catalog, POST text/plain JSON)
 * with localhost-only stateful sessionStorage mock for offline UI verification.
 */

function isLocalhostHost_() {
  if (typeof window === 'undefined' || !window.location) return false;
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1';
}

function isLocalMockActive_() {
  return isLocalhostHost_() && Boolean(CONFIG && (CONFIG.LOCAL_MOCK || !CONFIG.API_URL));
}

function formatRupiahUi(num) {
  const n = Math.round(Number(num) || 0);
  return 'Rp ' + n.toLocaleString('id-ID');
}

function escapeHtml(str) {
  if (str === undefined || str === null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function setupMobileNav() {
  const btn = document.getElementById('navToggleBtn');
  const nav = document.getElementById('siteNav');
  if (!btn || !nav) return;
  btn.addEventListener('click', () => {
    const isOpen = nav.classList.toggle('open');
    btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  });
}

function getLocalMockDb_() {
  const key = 'PO_LOCAL_MOCK_DB_V1';
  const raw = window.sessionStorage.getItem(key);
  if (raw) return JSON.parse(raw);

  const now = Date.now();
  const initial = {
    campaign: {
      campaign_id: 'CMP-001',
      title: 'Official Merch Event PO Batch 1',
      start_at: new Date(now - 86400000).toISOString(),
      end_at: new Date(now + 20 * 86400000).toISOString(),
      bank_name: 'QRIS ShopeePay Merchant',
      account_holder: 'Official Merch Event',
      status: 'ACTIVE'
    },
    payment_window_minutes: 1440,
    products: [
      { product_id: 'PRD-001', campaign_id: 'CMP-001', name: 'Kaos Oversize Official Merch', description: 'Katun combed 24s sablon plastisol edisi terbatas.', image_url: 'assets://PRD-001' },
      { product_id: 'PRD-002', campaign_id: 'CMP-001', name: 'Hoodie Boxy Merch', description: 'Fleece tebal 330gsm potongan boxy dengan bordir dada.', image_url: 'assets://PRD-002' },
      { product_id: 'PRD-003', campaign_id: 'CMP-001', name: 'Tote Bag Kanvas', description: 'Kanvas marsoto tebal muat laptop 14 inci.', image_url: 'assets://PRD-003' },
      { product_id: 'PRD-004', campaign_id: 'CMP-001', name: 'Sticker Pack Vinyl', description: 'Isi 6 stiker vinyl laminasi tahan air.', image_url: 'assets://PRD-004' }
    ],
    variants: [
      { variant_id: 'VAR-001', product_id: 'PRD-001', sku: 'KAOS-NAVY-S', size: 'S', color: 'Navy', price: 135000, quota: 20, available: 20 },
      { variant_id: 'VAR-002', product_id: 'PRD-001', sku: 'KAOS-NAVY-M', size: 'M', color: 'Navy', price: 135000, quota: 30, available: 30 },
      { variant_id: 'VAR-003', product_id: 'PRD-001', sku: 'KAOS-NAVY-L', size: 'L', color: 'Navy', price: 135000, quota: 30, available: 30 },
      { variant_id: 'VAR-004', product_id: 'PRD-001', sku: 'KAOS-NAVY-XL', size: 'XL', color: 'Navy', price: 135000, quota: 15, available: 15 },
      { variant_id: 'VAR-005', product_id: 'PRD-002', sku: 'HOODIE-CREAM-M', size: 'M', color: 'Cream', price: 285000, quota: 15, available: 15 },
      { variant_id: 'VAR-006', product_id: 'PRD-002', sku: 'HOODIE-CREAM-L', size: 'L', color: 'Cream', price: 285000, quota: 20, available: 20 },
      { variant_id: 'VAR-007', product_id: 'PRD-002', sku: 'HOODIE-CREAM-XL', size: 'XL', color: 'Cream', price: 285000, quota: 10, available: 10 },
      { variant_id: 'VAR-008', product_id: 'PRD-003', sku: 'TOTE-NAVY-ALL', size: 'All Size', color: 'Navy', price: 75000, quota: 40, available: 40 },
      { variant_id: 'VAR-009', product_id: 'PRD-004', sku: 'STICKER-MIX-ALL', size: 'All Size', color: 'Mix', price: 25000, quota: 50, available: 50 }
    ],
    shipping_zones: [
      { zone_id: 'ZON-01', zone_name: 'Jabodetabek', pickup_flag: false, flat_fee: 15000 },
      { zone_id: 'ZON-02', zone_name: 'Pulau Jawa', pickup_flag: false, flat_fee: 25000 },
      { zone_id: 'ZON-03', zone_name: 'Luar Jawa', pickup_flag: false, flat_fee: 45000 },
      { zone_id: 'ZON-04', zone_name: 'Ambil di Event', pickup_flag: true, flat_fee: 0 }
    ],
    orders: [],
    mutations: [
      {
        mutation_id: 'MUT-DEMO01',
        email_row_id: 'EML-DEMO01',
        amount: 99999,
        formatted_amount: 'Rp 99.999',
        txn_time: new Date().toISOString(),
        sender_name: 'PENGIRIM UJI',
        match_status: 'UNMATCHED',
        order_id: '',
        matched_by: 'SYSTEM_MAIL',
        note: 'Contoh mutasi unmatched untuk uji UI admin (mode lokal).',
        email_from: 'test@local.dev',
        email_subject: 'Notifikasi QRIS Masuk',
        dkim_pass: true,
        is_test: true
      }
    ],
    audit_logs: []
  };
  window.sessionStorage.setItem(key, JSON.stringify(initial));
  return initial;
}

function saveLocalMockDb_(db) {
  window.sessionStorage.setItem('PO_LOCAL_MOCK_DB_V1', JSON.stringify(db));
}

const API = {
  async get(action, params = {}) {
    if (params.token || params.id_token || params.access_token) {
      throw new Error('Security Error: Token autentikasi dilarang berada pada URL query.');
    }
    if (isLocalMockActive_()) {
      return this.mockDispatch_(action, params);
    }
    if (!CONFIG.API_URL) {
      throw new Error('API_URL belum dikonfigurasi pada frontend/js/config.js.');
    }
    const query = new URLSearchParams({ action, ...params });
    const res = await fetch(`${CONFIG.API_URL}?${query.toString()}`);
    return await res.json();
  },

  async post(action, data = {}) {
    if (isLocalMockActive_()) {
      return this.mockDispatch_(action, data);
    }
    if (!CONFIG.API_URL) {
      throw new Error('API_URL belum dikonfigurasi pada frontend/js/config.js.');
    }
    const payload = { action, ...data };
    const res = await fetch(`${CONFIG.API_URL}?action=${encodeURIComponent(action)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
    return await res.json();
  },

  mockDispatch_(action, data) {
    const db = getLocalMockDb_();

    if (action === 'get_catalog_bundle') {
      return Promise.resolve({
        status: 'ok',
        generated_at: new Date().toISOString(),
        campaign: db.campaign,
        payment_window_minutes: db.payment_window_minutes,
        products: db.products,
        variants: db.variants,
        shipping_zones: db.shipping_zones
      });
    }

    if (action === 'create_order') {
      const cust = data.customer || {};
      if (!data.consent_pdp) return Promise.resolve({ status: 'error', message: 'Persetujuan UU PDP wajib dicentang.' });
      if (!cust.full_name || !/^(08|628)\d{8,12}$/.test(String(cust.whatsapp || '').replace(/\s+/g, ''))) {
        return Promise.resolve({ status: 'error', message: 'Nama dan nomor WhatsApp Indonesia (08.../628...) wajib valid.' });
      }
      const zone = db.shipping_zones.find((z) => z.zone_id === data.zone_id);
      if (!zone) return Promise.resolve({ status: 'error', message: 'Zona pengiriman tidak valid.' });
      if (!zone.pickup_flag && (!cust.address || cust.address.trim().length < 10)) {
        return Promise.resolve({ status: 'error', message: 'Alamat pengiriman wajib diisi minimal 10 karakter.' });
      }

      let subtotal = 0;
      const itemsDetail = [];
      for (const it of data.items || []) {
        const v = db.variants.find((x) => x.variant_id === it.variant_id);
        if (!v || v.available < it.qty) {
          return Promise.resolve({ status: 'error', message: 'QUOTA_EXCEEDED: Stok tidak mencukupi.' });
        }
        v.available -= it.qty;
        subtotal += v.price * it.qty;
        const p = db.products.find((pr) => pr.product_id === v.product_id) || {};
        itemsDetail.push({ variant_id: v.variant_id, sku: v.sku, product_name: p.name, size: v.size, color: v.color, qty: it.qty, unit_price: v.price, line_total: v.price * it.qty });
      }

      const uniqueCode = (db.orders.length % 999) + 1;
      const expected = subtotal + zone.flat_fee + uniqueCode;
      const oid = 'ORD-' + Math.random().toString(16).slice(2, 10).toUpperCase();
      const tok = Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
      const now = new Date();
      const exp = new Date(now.getTime() + db.payment_window_minutes * 60000);

      const newOrder = {
        order_id: oid,
        token: tok,
        status: 'PENDING_PAYMENT',
        customer_name: cust.full_name,
        customer_whatsapp: cust.whatsapp,
        customer_email: cust.email,
        customer_address: zone.pickup_flag ? 'Ambil di Event' : cust.address,
        zone_name: zone.zone_name,
        is_pickup: zone.pickup_flag,
        subtotal,
        shipping_fee: zone.flat_fee,
        unique_code: uniqueCode,
        expected_amount: expected,
        formatted_expected_amount: formatRupiahUi(expected),
        created_at: now.toISOString(),
        expires_at: exp.toISOString(),
        paid_at: '',
        items: itemsDetail,
        shipment: null
      };
      db.orders.unshift(newOrder);
      saveLocalMockDb_(db);

      return Promise.resolve({
        status: 'ok',
        order_id: oid,
        token: tok,
        order_status: 'PENDING_PAYMENT',
        subtotal,
        shipping_fee: zone.flat_fee,
        unique_code: uniqueCode,
        expected_amount: expected,
        formatted_expected_amount: formatRupiahUi(expected),
        expires_at: exp.toISOString(),
        qris: {
          merchant_name: db.campaign.account_holder,
          payment_label: db.campaign.bank_name,
          qris_payload: '0002010102125802ID5919OFFICIAL MERCH EVENT5406' + expected + '6304MOCK',
          qris_mode: 'PREVIEW_NOT_CONFIGURED',
          qris_notice: 'Mode simulasi lokal browser (PO_LOCAL_MOCK=1).'
        }
      });
    }

    if (action === 'get_order_status') {
      const ord = db.orders.find((o) => o.order_id === String(data.order_id || '').toUpperCase() && o.token === data.token);
      if (!ord) return Promise.resolve({ status: 'error', message: 'Pesanan tidak ditemukan atau token tidak valid.' });
      return Promise.resolve({
        status: 'ok',
        order: ord,
        items: ord.items,
        shipment: ord.shipment,
        qris: ord.status === 'PENDING_PAYMENT' ? {
          merchant_name: db.campaign.account_holder,
          payment_label: db.campaign.bank_name,
          qris_payload: '0002010102125802ID5919OFFICIAL MERCH EVENT5406' + ord.expected_amount + '6304MOCK',
          qris_mode: 'PREVIEW_NOT_CONFIGURED',
          qris_notice: 'Mode simulasi lokal browser (PO_LOCAL_MOCK=1).'
        } : null
      });
    }

    if (action === 'cancel_order') {
      const ord = db.orders.find((o) => o.order_id === String(data.order_id || '').toUpperCase() && o.token === data.token);
      if (!ord || ord.status !== 'PENDING_PAYMENT') return Promise.resolve({ status: 'error', message: 'Pesanan tidak dapat dibatalkan.' });
      ord.status = 'CANCELLED';
      ord.items.forEach((it) => {
        const v = db.variants.find((x) => x.variant_id === it.variant_id);
        if (v) v.available += it.qty;
      });
      db.audit_logs.unshift({ audit_id: 'AUD-MOCK', actor: 'BUYER', action: 'BUYER_CANCEL', entity: 'ORDERS', entity_id: ord.order_id, old_value: 'PENDING_PAYMENT', new_value: 'CANCELLED', reason: 'Dibatalkan pembeli', created_at: new Date().toISOString() });
      saveLocalMockDb_(db);
      return Promise.resolve({ status: 'ok', order_status: 'CANCELLED' });
    }

    if (action === 'admin_dashboard_summary') {
      const paid = db.orders.filter((o) => ['PAID', 'IN_PRODUCTION', 'READY', 'SHIPPED', 'PICKED_UP', 'COMPLETED'].includes(o.status));
      const rev = paid.reduce((acc, o) => acc + o.expected_amount, 0);
      return Promise.resolve({
        status: 'ok',
        total_orders: db.orders.length,
        pending_orders: db.orders.filter((o) => o.status === 'PENDING_PAYMENT').length,
        paid_orders: paid.length,
        total_revenue: rev,
        formatted_revenue: formatRupiahUi(rev),
        anomaly_count: db.mutations.filter((m) => m.match_status !== 'MATCHED').length
      });
    }

    if (action === 'admin_list_orders') return Promise.resolve({ status: 'ok', items: db.orders });
    if (action === 'admin_list_mutations') return Promise.resolve({ status: 'ok', items: db.mutations });
    if (action === 'admin_sync_emails') return Promise.resolve({ status: 'ok', threads_scanned: 0, emails_ingested: 0, reconcile: { processed: 0, matched: 0, anomalies: 0 } });
    if (action === 'admin_manual_match') {
      const mut = db.mutations.find((m) => m.mutation_id === data.mutation_id);
      const ord = db.orders.find((o) => o.order_id === data.order_id);
      if (!mut || !ord || !data.reason) return Promise.resolve({ status: 'error', message: 'Data atau alasan tidak lengkap.' });
      mut.match_status = 'MATCHED';
      mut.order_id = ord.order_id;
      ord.status = 'PAID';
      ord.paid_at = new Date().toISOString();
      db.audit_logs.unshift({ audit_id: 'AUD-' + Date.now(), actor: 'admin@local', action: 'MANUAL_MATCH', entity: 'ORDERS', entity_id: ord.order_id, old_value: 'PENDING_PAYMENT', new_value: 'PAID', reason: data.reason, created_at: new Date().toISOString() });
      saveLocalMockDb_(db);
      return Promise.resolve({ status: 'ok', order_id: ord.order_id });
    }
    if (action === 'admin_update_fulfillment') {
      const ord = db.orders.find((o) => o.order_id === data.order_id);
      if (!ord) return Promise.resolve({ status: 'error', message: 'Pesanan tidak ditemukan.' });
      const oldSt = ord.status;
      ord.status = data.next_status;
      if (data.next_status === 'PAID' && !ord.paid_at) ord.paid_at = new Date().toISOString();
      if (data.next_status === 'SHIPPED') ord.shipment = { fulfillment_method: 'DELIVERY', courier: data.courier || 'JNE', tracking_no: data.tracking_no || 'RESI-LOCAL', shipped_at: new Date().toISOString() };
      if (data.next_status === 'PICKED_UP') ord.shipment = { fulfillment_method: 'PICKUP_EVENT', courier: 'BOOTH_EVENT', tracking_no: 'PICKED_UP', picked_up_at: new Date().toISOString() };
      db.audit_logs.unshift({ audit_id: 'AUD-' + Date.now(), actor: 'admin@local', action: 'ADMIN_UPDATE_STATUS', entity: 'ORDERS', entity_id: ord.order_id, old_value: oldSt, new_value: data.next_status, reason: data.reason || 'Update status', created_at: new Date().toISOString() });
      saveLocalMockDb_(db);
      return Promise.resolve({ status: 'ok', old_status: oldSt, new_status: data.next_status });
    }
    if (action === 'admin_save_product_variant') {
      const d = data.data || {};
      const v = db.variants.find((x) => x.variant_id === d.variant_id);
      if (v) {
        v.price = Number(d.price) || v.price;
        v.quota = Number(d.quota) || v.quota;
        v.available = Math.max(0, v.quota);
      }
      saveLocalMockDb_(db);
      return Promise.resolve({ status: 'ok' });
    }
    if (action === 'admin_save_campaign') {
      Object.assign(db.campaign, data.campaign || {});
      saveLocalMockDb_(db);
      return Promise.resolve({ status: 'ok' });
    }
    if (action === 'admin_get_reports') {
      return Promise.resolve({
        status: 'ok',
        production_recap: db.variants.map((v) => ({ sku: v.sku, product_name: v.product_id, size: v.size, color: v.color, qty_to_produce: v.quota - v.available, gross_value: (v.quota - v.available) * v.price })),
        reconciliation: { paid_orders_count: db.orders.filter((o) => o.status === 'PAID').length, orders_expected_total: 0, mutations_matched_total: 0, variance: 0, anomalies: [] },
        data_quality: [{ id: 'DQ-01', rule: 'Keunikan nominal PENDING_PAYMENT', violations: 0, pass: true }]
      });
    }
    if (action === 'admin_audit_logs') {
      return Promise.resolve({ status: 'ok', items: db.audit_logs, total: db.audit_logs.length, limit: 25, offset: 0 });
    }

    return Promise.resolve({ status: 'ok' });
  }
};
