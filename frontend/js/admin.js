/**
 * admin.js
 * Google OAuth admin portal, lazy-loaded ARIA tabs, Escape-closable modal,
 * manual match / fulfillment updates, and safe CSV export.
 */

let adminIdToken = window.sessionStorage.getItem('PO_ADMIN_ID_TOKEN') || '';
let adminModalAction = null;
let lastFocusedBeforeModal = null;
let cachedReportsData = null;

const adminLoadedTabs = {
  mutations: false,
  orders: false,
  catalog: false,
  reports: false,
  audit: false
};

function escapeCsvUi_(val) {
  let str = String(val === undefined || val === null ? '' : val);
  if (/^[=+\-@\t\r]/.test(str)) str = "'" + str;
  return '"' + str.replace(/"/g, '""') + '"';
}

function showAuthError_(msg) {
  const el = document.getElementById('authErrorBox');
  el.hidden = false;
  el.innerText = msg;
}

function handleGoogleCredential_(response) {
  if (!response || !response.credential) {
    showAuthError_('Login Google dibatalkan atau gagal.');
    return;
  }
  adminIdToken = response.credential;
  window.sessionStorage.setItem('PO_ADMIN_ID_TOKEN', adminIdToken);
  enterAdminWorkspace_();
}

function initGoogleAdminAuth_() {
  if (isLocalMockActive_()) {
    document.getElementById('localMockLoginBox').hidden = false;
  }

  if (adminIdToken) {
    enterAdminWorkspace_();
    return;
  }

  if (CONFIG.GOOGLE_CLIENT_ID && typeof google !== 'undefined' && google.accounts && google.accounts.id) {
    google.accounts.id.initialize({
      client_id: CONFIG.GOOGLE_CLIENT_ID,
      callback: handleGoogleCredential_
    });
    google.accounts.id.renderButton(document.getElementById('googleSignInBtnBox'), {
      theme: 'outline',
      size: 'large',
      text: 'signin_with'
    });
  } else {
    document.getElementById('googleSignInBtnBox').innerHTML =
      '<div class="state-box">Google Client ID belum diisi pada <code>config.js</code>. Isi <code>PO_GOOGLE_CLIENT_ID</code> atau aktifkan mode uji lokal pada localhost.</div>';
  }
}

async function enterAdminWorkspace_() {
  document.getElementById('authErrorBox').hidden = true;
  try {
    const sum = await API.post('admin_dashboard_summary', { id_token: adminIdToken });
    if (!sum || sum.status !== 'ok') {
      throw new Error((sum && sum.message) || 'Akses admin ditolak.');
    }
    document.getElementById('adminAuthGate').hidden = true;
    document.getElementById('adminWorkspace').hidden = false;
    document.getElementById('btnAdminLogout').hidden = false;

    document.getElementById('sumTotalOrders').innerText = sum.total_orders || 0;
    document.getElementById('sumPendingOrders').innerText = sum.pending_orders || 0;
    document.getElementById('sumPaidOrders').innerText = sum.paid_orders || 0;
    document.getElementById('sumTotalRevenue').innerText = sum.formatted_revenue || 'Rp 0';
    document.getElementById('sumAnomalyCount').innerText = sum.anomaly_count || 0;

    await ensureTabLoaded_('mutations', true);
  } catch (err) {
    adminIdToken = '';
    window.sessionStorage.removeItem('PO_ADMIN_ID_TOKEN');
    document.getElementById('adminAuthGate').hidden = false;
    document.getElementById('adminWorkspace').hidden = true;
    showAuthError_(err.message);
  }
}

function switchAdminTab_(tabKey) {
  const tabs = [
    { key: 'mutations', btn: 'tabBtnMutations', panel: 'panelMutations' },
    { key: 'orders', btn: 'tabBtnOrders', panel: 'panelOrders' },
    { key: 'catalog', btn: 'tabBtnCatalog', panel: 'panelCatalog' },
    { key: 'reports', btn: 'tabBtnReports', panel: 'panelReports' },
    { key: 'bi', btn: 'tabBtnBi', panel: 'panelBi' },
    { key: 'audit', btn: 'tabBtnAudit', panel: 'panelAudit' }
  ];

  tabs.forEach((t) => {
    const isSel = t.key === tabKey;
    document.getElementById(t.btn).setAttribute('aria-selected', isSel ? 'true' : 'false');
    document.getElementById(t.panel).hidden = !isSel;
  });

  ensureTabLoaded_(tabKey, false);
}

async function ensureTabLoaded_(tabKey, force) {
  if (!force && adminLoadedTabs[tabKey]) return;
  adminLoadedTabs[tabKey] = true;

  if (tabKey === 'mutations') await loadMutationsTab_();
  else if (tabKey === 'orders') await loadOrdersTab_();
  else if (tabKey === 'catalog') await loadCatalogAdminTab_();
  else if (tabKey === 'reports') await loadReportsTab_();
  else if (tabKey === 'bi') await loadBiTab_();
  else if (tabKey === 'audit') await loadAuditTab_();
}

async function loadMutationsTab_() {
  const stateBox = document.getElementById('mutStateBox');
  const tbody = document.getElementById('mutationsTableBody');
  const filter = document.getElementById('mutStatusFilter').value;

  stateBox.hidden = false;
  stateBox.className = 'state-box';
  stateBox.innerText = 'Memuat mutasi email bank...';
  tbody.innerHTML = '';

  try {
    const res = await API.post('admin_list_mutations', { id_token: adminIdToken, status_filter: filter });
    if (!res || res.status !== 'ok') throw new Error((res && res.message) || 'Gagal memuat mutasi.');

    const items = res.items || [];
    if (items.length === 0) {
      stateBox.innerText = 'Belum ada mutasi pada filter ini. Klik Sinkronkan Email untuk memeriksa kotak masuk Gmail.';
      return;
    }

    stateBox.hidden = true;
    tbody.innerHTML = items.map((m) => {
      const canManual = m.match_status === 'UNMATCHED' || m.match_status === 'LATE_PAYMENT';
      const badgeCls = m.match_status === 'MATCHED' ? 'badge-paid' : m.match_status === 'REJECTED_SPOOF' ? 'badge-err' : 'badge-warn';
      const actionHtml = canManual
        ? `<button type="button" class="btn btn-primary btn-sm" onclick="openManualMatchModal('${escapeHtml(m.mutation_id)}', ${m.amount})">Cocokkan</button>`
        : '-';
      return `
        <tr>
          <td class="mono">${escapeHtml(m.mutation_id)}</td>
          <td class="mono"><strong>${escapeHtml(m.formatted_amount)}</strong></td>
          <td><div>${escapeHtml(m.sender_name)}</div><div style="font-size:0.78rem; color:var(--ink-secondary);">${escapeHtml(m.email_subject)}</div></td>
          <td><span class="badge ${m.dkim_pass ? 'badge-paid' : 'badge-err'}">${m.dkim_pass ? 'PASS' : 'FAIL'}</span></td>
          <td><span class="badge ${badgeCls}">${escapeHtml(m.match_status)}</span></td>
          <td class="mono">${escapeHtml(m.order_id || '-')}</td>
          <td>${actionHtml}</td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    stateBox.hidden = false;
    stateBox.className = 'state-box is-error';
    stateBox.innerText = err.message;
  }
}

async function loadOrdersTab_() {
  const stateBox = document.getElementById('ordersStateBox');
  const tbody = document.getElementById('ordersTableBody');
  const filter = document.getElementById('orderStatusFilter').value;

  stateBox.hidden = false;
  stateBox.className = 'state-box';
  stateBox.innerText = 'Memuat daftar pesanan...';
  tbody.innerHTML = '';

  try {
    const res = await API.post('admin_list_orders', { id_token: adminIdToken, filters: { status: filter } });
    if (!res || res.status !== 'ok') throw new Error((res && res.message) || 'Gagal memuat pesanan.');

    const items = res.items || [];
    if (items.length === 0) {
      stateBox.innerText = 'Belum ada pesanan pada filter ini.';
      return;
    }

    stateBox.hidden = true;
    tbody.innerHTML = items.map((o) => {
      const itemSummary = (o.items || []).map((i) => `${escapeHtml(i.sku)} x${i.qty}`).join(', ');
      const shipText = o.shipment && o.shipment.tracking_no ? `${escapeHtml(o.shipment.courier)} (${escapeHtml(o.shipment.tracking_no)})` : escapeHtml(o.zone_name);
      const actions = [];
      if (o.status === 'PENDING_PAYMENT') {
        actions.push(`<button type="button" class="btn btn-primary btn-sm" onclick="openStatusModal('${escapeHtml(o.order_id)}', 'PAID', true)">Konfirmasi Bayar</button>`);
      } else if (o.status === 'PAID') {
        actions.push(`<button type="button" class="btn btn-secondary btn-sm" onclick="quickStatusUpdate('${escapeHtml(o.order_id)}', 'IN_PRODUCTION')">Produksi</button>`);
        actions.push(`<button type="button" class="btn btn-danger btn-sm" onclick="openStatusModal('${escapeHtml(o.order_id)}', 'REFUNDED', true)">Refund</button>`);
      } else if (o.status === 'IN_PRODUCTION') {
        actions.push(`<button type="button" class="btn btn-secondary btn-sm" onclick="quickStatusUpdate('${escapeHtml(o.order_id)}', 'READY')">Siap</button>`);
      } else if (o.status === 'READY') {
        actions.push(o.is_pickup
          ? `<button type="button" class="btn btn-primary btn-sm" onclick="quickStatusUpdate('${escapeHtml(o.order_id)}', 'PICKED_UP')">Diambil</button>`
          : `<button type="button" class="btn btn-primary btn-sm" onclick="openShipModal('${escapeHtml(o.order_id)}')">Input Resi</button>`);
      } else if (o.status === 'SHIPPED' || o.status === 'PICKED_UP') {
        actions.push(`<button type="button" class="btn btn-secondary btn-sm" onclick="quickStatusUpdate('${escapeHtml(o.order_id)}', 'COMPLETED')">Selesai</button>`);
      }

      return `
        <tr>
          <td class="mono"><strong>${escapeHtml(o.order_id)}</strong></td>
          <td><div>${escapeHtml(o.customer_name)}</div><div class="mono" style="font-size:0.78rem; color:var(--ink-secondary);">${escapeHtml(o.customer_whatsapp)}</div></td>
          <td style="font-size:0.82rem;">${itemSummary}</td>
          <td class="mono">${escapeHtml(o.formatted_expected_amount)}</td>
          <td><span class="badge badge-info">${escapeHtml(o.status)}</span></td>
          <td style="font-size:0.82rem;">${shipText}</td>
          <td><div style="display:flex; gap:6px; flex-wrap:wrap;">${actions.join('') || '-'}</div></td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    stateBox.hidden = false;
    stateBox.className = 'state-box is-error';
    stateBox.innerText = err.message;
  }
}

async function loadCatalogAdminTab_() {
  const stateBox = document.getElementById('catAdminStateBox');
  const tbody = document.getElementById('variantsTableBody');
  stateBox.hidden = false;
  stateBox.className = 'state-box';
  stateBox.innerText = 'Memuat data kampanye dan varian...';

  try {
    const res = await API.get('get_catalog_bundle');
    if (!res || res.status !== 'ok') throw new Error('Gagal memuat katalog.');
    stateBox.hidden = true;

    if (res.campaign) {
      document.getElementById('campTitleInput').value = res.campaign.title || '';
      document.getElementById('campStatusInput').value = String(res.campaign.status || 'ACTIVE').toUpperCase();
    }

    tbody.innerHTML = (res.variants || []).map((v) => `
      <tr>
        <td class="mono"><strong>${escapeHtml(v.sku)}</strong></td>
        <td>${escapeHtml(v.size)} / ${escapeHtml(v.color)}</td>
        <td><input type="number" id="price_${escapeHtml(v.variant_id)}" class="form-control mono" value="${v.price}" min="100" style="min-width:110px;"></td>
        <td><input type="number" id="quota_${escapeHtml(v.variant_id)}" class="form-control mono" value="${v.quota}" min="0" style="min-width:90px;"></td>
        <td class="mono">${v.available}</td>
        <td><button type="button" class="btn btn-primary btn-sm" onclick="saveVariantRow('${escapeHtml(v.variant_id)}')">Simpan</button></td>
      </tr>
    `).join('');
  } catch (err) {
    stateBox.hidden = false;
    stateBox.className = 'state-box is-error';
    stateBox.innerText = err.message;
  }
}

async function saveVariantRow(variantId) {
  const price = parseInt(document.getElementById(`price_${variantId}`).value, 10);
  const quota = parseInt(document.getElementById(`quota_${variantId}`).value, 10);
  try {
    const res = await API.post('admin_save_product_variant', {
      id_token: adminIdToken,
      mode: 'update_variant',
      data: { variant_id: variantId, price, quota }
    });
    if (!res || res.status !== 'ok') throw new Error((res && res.message) || 'Gagal menyimpan varian.');
    window.sessionStorage.removeItem('PO_CATALOG_SWR_V1');
    adminLoadedTabs.audit = false;
    alert('Varian berhasil diperbarui.');
    await loadCatalogAdminTab_();
  } catch (err) {
    alert(err.message);
  }
}

async function loadReportsTab_() {
  const stateBox = document.getElementById('reportsStateBox');
  stateBox.hidden = false;
  stateBox.className = 'state-box';
  stateBox.innerText = 'Menghitung rekap produksi dan audit kualitas data...';

  try {
    const res = await API.post('admin_get_reports', { id_token: adminIdToken, report_type: 'all' });
    if (!res || res.status !== 'ok') throw new Error((res && res.message) || 'Gagal memuat laporan.');
    cachedReportsData = res;
    stateBox.hidden = true;

    const r = res.reconciliation || {};
    document.getElementById('reconSummaryBox').innerHTML = `
      <div class="state-box" style="text-align:left;">
        <strong>Rekonsiliasi Keuangan:</strong> Pesanan Lunas: <span class="mono">${r.paid_orders_count || 0}</span> |
        Tagihan Terbayar: <span class="mono">${formatRupiahUi(r.orders_expected_total)}</span> |
        Mutasi Matched: <span class="mono">${formatRupiahUi(r.mutations_matched_total)}</span> |
        Selisih: <span class="mono">${formatRupiahUi(r.variance)}</span>
      </div>
    `;

    document.getElementById('productionRecapBody').innerHTML = (res.production_recap || []).map((row) => `
      <tr>
        <td class="mono">${escapeHtml(row.sku)}</td>
        <td>${escapeHtml(row.product_name)}</td>
        <td>${escapeHtml(row.size)} / ${escapeHtml(row.color)}</td>
        <td class="mono"><strong>${row.qty_to_produce}</strong></td>
        <td class="mono">${formatRupiahUi(row.gross_value)}</td>
      </tr>
    `).join('') || '<tr><td colspan="5">Belum ada pesanan terbayar.</td></tr>';

    document.getElementById('dqAuditBody').innerHTML = (res.data_quality || []).map((dq) => `
      <tr>
        <td class="mono"><strong>${escapeHtml(dq.id)}</strong></td>
        <td>${escapeHtml(dq.rule)}</td>
        <td class="mono">${dq.violations}</td>
        <td><span class="badge ${dq.pass ? 'badge-paid' : 'badge-err'}">${dq.pass ? 'PASS' : 'FAIL'}</span></td>
      </tr>
    `).join('');
  } catch (err) {
    stateBox.hidden = false;
    stateBox.className = 'state-box is-error';
    stateBox.innerText = err.message;
  }
}

async function loadAuditTab_() {
  const stateBox = document.getElementById('auditStateBox');
  const tbody = document.getElementById('auditTableBody');
  stateBox.hidden = false;
  stateBox.className = 'state-box';
  stateBox.innerText = 'Memuat audit log...';

  try {
    const res = await API.post('admin_audit_logs', { id_token: adminIdToken, limit: 50, offset: 0 });
    if (!res || res.status !== 'ok') throw new Error((res && res.message) || 'Gagal memuat audit log.');
    const items = res.items || [];
    if (items.length === 0) {
      stateBox.innerText = 'Belum ada entri audit log.';
      tbody.innerHTML = '';
      return;
    }
    stateBox.hidden = true;
    tbody.innerHTML = items.map((a) => `
      <tr>
        <td class="mono" style="font-size:0.78rem;">${escapeHtml(a.created_at)}</td>
        <td>${escapeHtml(a.actor)}</td>
        <td class="mono">${escapeHtml(a.action)}</td>
        <td class="mono">${escapeHtml(a.entity)}:${escapeHtml(a.entity_id)}</td>
        <td style="font-size:0.8rem;">${escapeHtml(a.old_value)} -> ${escapeHtml(a.new_value)}</td>
        <td style="font-size:0.82rem;">${escapeHtml(a.reason)}</td>
      </tr>
    `).join('');
  } catch (err) {
    stateBox.hidden = false;
    stateBox.className = 'state-box is-error';
    stateBox.innerText = err.message;
  }
}

const biCharts = {};

function renderBiChart_(canvasId, config) {
  if (typeof window.Chart !== 'function') return;
  const el = document.getElementById(canvasId);
  if (!el) return;
  if (biCharts[canvasId]) biCharts[canvasId].destroy();
  biCharts[canvasId] = new window.Chart(el.getContext('2d'), config);
}

async function loadBiTab_() {
  const stateBox = document.getElementById('biStateBox');
  const metaBox = document.getElementById('biMetaBox');
  const zoneBody = document.getElementById('biZoneTableBody');

  stateBox.hidden = false;
  stateBox.className = 'state-box';
  stateBox.innerText = 'Memuat metrik Business Intelligence dari Data Mart Star Schema...';

  try {
    const res = await API.post('admin_bi_dashboard', { id_token: adminIdToken });
    if (!res || res.status !== 'ok') throw new Error((res && res.message) || 'Gagal memuat dashboard BI.');
    stateBox.hidden = true;

    const k = res.kpis || {};
    const rc = res.mart_row_counts || {};
    const lastEtl = res.last_etl_at ? new Date(res.last_etl_at).toLocaleString('id-ID') : 'Belum pernah dijalankan';

    metaBox.innerHTML = `
      <div class="state-box" style="text-align:left; font-size:0.84rem;">
        <strong>Status Data Mart (Star Schema):</strong> Terakhir ETL: <span class="mono">${escapeHtml(lastEtl)}</span> |
        FACT_ORDER_SALES: <strong class="mono">${rc.fact_order_sales || 0}</strong> baris |
        DIM_DATE: <strong class="mono">${rc.dim_date || 0}</strong> |
        DIM_PRODUCT_VARIANT: <strong class="mono">${rc.dim_product_variant || 0}</strong> |
        DIM_PAYMENT_CHANNEL: <strong class="mono">${rc.dim_payment_channel || 0}</strong>
      </div>
    `;

    document.getElementById('biKpiConv').innerText = `${k.conversion_rate_pct || 0}%`;
    document.getElementById('biKpiAov').innerText = k.formatted_aov || formatRupiahUi(k.aov || 0);
    document.getElementById('biKpiSellThrough').innerText = `${k.sell_through_rate_pct || 0}%`;
    document.getElementById('biKpiLag').innerText = `${k.avg_payment_lag_minutes || 0} mnt`;

    const daily = res.daily_trend || [];
    renderBiChart_('chartBiDaily', {
      type: 'bar',
      data: {
        labels: daily.map((d) => d.full_date),
        datasets: [{
          label: 'Pendapatan Lunas (Rp)',
          data: daily.map((d) => d.revenue),
          backgroundColor: '#1e3a5f',
          borderRadius: 4
        }]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
    });

    const variants = (res.variant_utilization || []).slice(0, 8);
    renderBiChart_('chartBiVariants', {
      type: 'bar',
      data: {
        labels: variants.map((v) => v.sku),
        datasets: [{
          label: 'Sell-Through (%)',
          data: variants.map((v) => v.sell_through_pct),
          backgroundColor: '#2d6a4f',
          borderRadius: 4
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        scales: { x: { max: 100 } },
        plugins: { legend: { display: false } }
      }
    });

    const channels = res.channel_breakdown || [];
    renderBiChart_('chartBiChannels', {
      type: 'doughnut',
      data: {
        labels: channels.length ? channels.map((c) => c.issuer_name) : ['Belum ada transaksi lunas'],
        datasets: [{
          data: channels.length ? channels.map((c) => c.orders_count) : [1],
          backgroundColor: ['#1e3a5f', '#2d6a4f', '#b45309', '#6d28d9', '#0f766e', '#9ca3af']
        }]
      },
      options: { responsive: true, maintainAspectRatio: false }
    });

    const funnel = res.funnel || [];
    renderBiChart_('chartBiFunnel', {
      type: 'bar',
      data: {
        labels: funnel.map((f) => f.label),
        datasets: [{
          label: 'Jumlah Pesanan',
          data: funnel.map((f) => f.count),
          backgroundColor: ['#1e3a5f', '#2d6a4f', '#0f766e', '#b91c1c'],
          borderRadius: 4
        }]
      },
      options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
    });

    const zones = res.zone_breakdown || [];
    zoneBody.innerHTML = zones.length
      ? zones.map((z) => `
          <tr>
            <td><strong>${escapeHtml(z.zone_name)}</strong></td>
            <td class="mono">${escapeHtml(z.fulfillment_type)}</td>
            <td class="mono">${z.orders_count}</td>
            <td class="mono">${formatRupiahUi(z.revenue)}</td>
          </tr>
        `).join('')
      : '<tr><td colspan="4">Belum ada pesanan lunas pada Data Mart. Klik Refresh Data Warehouse (ETL).</td></tr>';
  } catch (err) {
    stateBox.hidden = false;
    stateBox.className = 'state-box is-error';
    stateBox.innerText = err.message;
  }
}

function openAdminModal_(title, fieldsHtml, onSubmit) {
  lastFocusedBeforeModal = document.activeElement;
  document.getElementById('adminModalTitle').innerText = title;
  document.getElementById('adminModalFields').innerHTML = fieldsHtml;
  document.getElementById('adminModalError').hidden = true;
  adminModalAction = onSubmit;
  document.getElementById('adminModal').classList.add('open');
  const firstInput = document.getElementById('adminModalFields').querySelector('input, select, textarea');
  if (firstInput) firstInput.focus();
}

function closeAdminModal_() {
  document.getElementById('adminModal').classList.remove('open');
  adminModalAction = null;
  if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
    lastFocusedBeforeModal.focus();
  }
}

function openManualMatchModal(mutationId, amount) {
  openAdminModal_(
    'Cocokkan Mutasi Manual',
    `
      <p style="margin-top:0; font-size:0.875rem;">Mutasi <strong class="mono">${escapeHtml(mutationId)}</strong> (${formatRupiahUi(amount)})</p>
      <div class="form-group">
        <label for="mmOrderId" class="form-label">Order ID Tujuan</label>
        <input id="mmOrderId" type="text" class="form-control mono" placeholder="ORD-XXXXXXXX" required>
      </div>
      <div class="form-group">
        <label for="mmReason" class="form-label">Alasan Pencocokan Manual (Wajib)</label>
        <input id="mmReason" type="text" class="form-control" placeholder="Contoh: Verifikasi mutasi ShopeePay harian" required>
      </div>
    `,
    async () => {
      const orderId = document.getElementById('mmOrderId').value.trim().toUpperCase();
      const reason = document.getElementById('mmReason').value.trim();
      const res = await API.post('admin_manual_match', { id_token: adminIdToken, mutation_id: mutationId, order_id: orderId, reason });
      if (!res || res.status !== 'ok') throw new Error((res && res.message) || 'Gagal mencocokkan.');
      adminLoadedTabs.orders = false;
      adminLoadedTabs.reports = false;
      adminLoadedTabs.audit = false;
      await loadMutationsTab_();
    }
  );
}

function openStatusModal(orderId, nextStatus, requireReason) {
  openAdminModal_(
    `Ubah Status ${orderId} -> ${nextStatus}`,
    `
      <div class="form-group">
        <label for="stReasonInput" class="form-label">Alasan / Catatan (${requireReason ? 'Wajib' : 'Opsional'})</label>
        <input id="stReasonInput" type="text" class="form-control" placeholder="Contoh: Dana masuk terkonfirmasi di aplikasi merchant" ${requireReason ? 'required' : ''}>
      </div>
    `,
    async () => {
      const reason = document.getElementById('stReasonInput').value.trim();
      const res = await API.post('admin_update_fulfillment', { id_token: adminIdToken, order_id: orderId, next_status: nextStatus, reason });
      if (!res || res.status !== 'ok') throw new Error((res && res.message) || 'Gagal mengubah status.');
      adminLoadedTabs.reports = false;
      adminLoadedTabs.audit = false;
      await loadOrdersTab_();
    }
  );
}

function openShipModal(orderId) {
  openAdminModal_(
    `Input Resi Pengiriman (${orderId})`,
    `
      <div class="form-group">
        <label for="shipCourier" class="form-label">Nama Kurir</label>
        <input id="shipCourier" type="text" class="form-control" placeholder="JNE / J&T / SiCepat" required>
      </div>
      <div class="form-group">
        <label for="shipTracking" class="form-label">Nomor Resi</label>
        <input id="shipTracking" type="text" class="form-control mono" placeholder="Nomor resi ekspedisi" required>
      </div>
    `,
    async () => {
      const courier = document.getElementById('shipCourier').value.trim();
      const trackingNo = document.getElementById('shipTracking').value.trim();
      const res = await API.post('admin_update_fulfillment', { id_token: adminIdToken, order_id: orderId, next_status: 'SHIPPED', courier, tracking_no: trackingNo });
      if (!res || res.status !== 'ok') throw new Error((res && res.message) || 'Gagal menyimpan resi.');
      adminLoadedTabs.audit = false;
      await loadOrdersTab_();
    }
  );
}

async function quickStatusUpdate(orderId, nextStatus) {
  try {
    const res = await API.post('admin_update_fulfillment', { id_token: adminIdToken, order_id: orderId, next_status: nextStatus, reason: 'Update tahap fulfillment' });
    if (!res || res.status !== 'ok') throw new Error((res && res.message) || 'Gagal memperbarui status.');
    adminLoadedTabs.reports = false;
    adminLoadedTabs.audit = false;
    await loadOrdersTab_();
  } catch (err) {
    alert(err.message);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  setupMobileNav();
  initGoogleAdminAuth_();

  document.getElementById('btnLocalMockAdmin').addEventListener('click', () => {
    adminIdToken = 'mock_token_admin';
    window.sessionStorage.setItem('PO_ADMIN_ID_TOKEN', adminIdToken);
    enterAdminWorkspace_();
  });

  document.getElementById('btnAdminLogout').addEventListener('click', () => {
    adminIdToken = '';
    window.sessionStorage.removeItem('PO_ADMIN_ID_TOKEN');
    window.location.reload();
  });

  document.getElementById('tabBtnMutations').addEventListener('click', () => switchAdminTab_('mutations'));
  document.getElementById('tabBtnOrders').addEventListener('click', () => switchAdminTab_('orders'));
  document.getElementById('tabBtnCatalog').addEventListener('click', () => switchAdminTab_('catalog'));
  document.getElementById('tabBtnReports').addEventListener('click', () => switchAdminTab_('reports'));
  document.getElementById('tabBtnBi').addEventListener('click', () => switchAdminTab_('bi'));
  document.getElementById('tabBtnAudit').addEventListener('click', () => switchAdminTab_('audit'));

  document.getElementById('btnRunWarehouseEtl').addEventListener('click', async () => {
    const btn = document.getElementById('btnRunWarehouseEtl');
    btn.disabled = true;
    btn.innerText = 'Menjalankan ETL...';
    try {
      const res = await API.post('admin_run_etl', { id_token: adminIdToken });
      if (!res || res.status !== 'ok') throw new Error((res && res.message) || 'Gagal menjalankan ETL.');
      const bal = res.reconciliation && res.reconciliation.balanced ? 'BALANCED (OLTP = OLAP)' : 'PERLU CEK';
      alert(`ETL Star Schema selesai.\nBaris Fakta: ${res.row_counts.fact_order_sales}\nStatus Rekonsiliasi: ${bal}`);
      await loadBiTab_();
    } catch (err) {
      alert(err.message);
    } finally {
      btn.disabled = false;
      btn.innerText = 'Refresh Data Warehouse (ETL)';
    }
  });

  document.getElementById('mutStatusFilter').addEventListener('change', loadMutationsTab_);
  document.getElementById('orderStatusFilter').addEventListener('change', loadOrdersTab_);
  document.getElementById('btnReloadOrders').addEventListener('click', loadOrdersTab_);
  document.getElementById('btnReloadAudit').addEventListener('click', loadAuditTab_);

  document.getElementById('btnSyncEmails').addEventListener('click', async () => {
    try {
      const res = await API.post('admin_sync_emails', { id_token: adminIdToken });
      if (!res || res.status !== 'ok') throw new Error((res && res.message) || 'Gagal sinkronisasi email.');
      alert(`Sinkronisasi selesai. Email dipindai: ${res.threads_scanned || 0}, masuk baru: ${res.emails_ingested || 0}.`);
      await enterAdminWorkspace_();
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById('campaignForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await API.post('admin_save_campaign', {
        id_token: adminIdToken,
        campaign: {
          title: document.getElementById('campTitleInput').value.trim(),
          status: document.getElementById('campStatusInput').value
        }
      });
      if (!res || res.status !== 'ok') throw new Error((res && res.message) || 'Gagal menyimpan kampanye.');
      window.sessionStorage.removeItem('PO_CATALOG_SWR_V1');
      alert('Kampanye diperbarui.');
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById('btnExportProductionCsv').addEventListener('click', () => {
    if (!cachedReportsData || !cachedReportsData.production_recap) return;
    const headers = ['sku', 'product_name', 'size', 'color', 'qty_to_produce', 'gross_value'];
    const lines = [headers.join(',')];
    cachedReportsData.production_recap.forEach((row) => {
      lines.push(headers.map((h) => escapeCsvUi_(row[h])).join(','));
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rekap_produksi_merch_po.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  });

  document.getElementById('btnCloseModal').addEventListener('click', closeAdminModal_);
  document.getElementById('btnCancelModal').addEventListener('click', closeAdminModal_);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.getElementById('adminModal').classList.contains('open')) {
      closeAdminModal_();
    }
  });
  document.getElementById('adminModalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('adminModalError');
    errEl.hidden = true;
    try {
      if (adminModalAction) await adminModalAction();
      closeAdminModal_();
    } catch (err) {
      errEl.hidden = false;
      errEl.innerText = err.message;
    }
  });
});
