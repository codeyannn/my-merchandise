/**
 * order.js
 * Dynamic QRIS renderer, 60-minute countdown, automatic QR wipe on PAID/EXPIRED/CANCELLED,
 * and buyer self-cancellation.
 */

let currentOrderId = '';
let currentOrderToken = '';
let orderCountdownTimer = null;

function parseOrderFragment_() {
  const hash = (window.location.hash || '').replace(/^#/, '');
  if (!hash) return null;
  const params = new URLSearchParams(hash);
  const oid = params.get('order');
  const tok = params.get('token');
  if (oid && tok) {
    return { order_id: oid.trim().toUpperCase(), token: tok.trim() };
  }
  return null;
}

function getStatusBadgeClass_(status) {
  if (['PAID', 'IN_PRODUCTION', 'READY', 'SHIPPED', 'PICKED_UP', 'COMPLETED'].includes(status)) return 'badge-paid';
  if (['EXPIRED', 'CANCELLED', 'REFUNDED'].includes(status)) return 'badge-err';
  return 'badge-warn';
}

function renderOrderToDom_(res) {
  const ord = res.order;
  const items = res.items || [];
  const ship = res.shipment;
  const qris = res.qris;

  document.getElementById('orderStateBox').hidden = true;
  document.getElementById('orderDetailSection').hidden = false;

  document.getElementById('orderIdLabel').innerText = ord.order_id;
  const badge = document.getElementById('orderStatusBadge');
  badge.className = 'badge ' + getStatusBadgeClass_(ord.status);
  badge.innerText = ord.status;

  document.getElementById('detSubtotal').innerText = formatRupiahUi(ord.subtotal);
  document.getElementById('detZoneLabel').innerText = `Ongkos Kirim (${ord.zone_name || '-'})`;
  document.getElementById('detShipping').innerText = formatRupiahUi(ord.shipping_fee);
  document.getElementById('detUniqueCode').innerText = formatRupiahUi(ord.unique_code);
  document.getElementById('detTotal').innerText = formatRupiahUi(ord.expected_amount);

  document.getElementById('orderItemsBox').innerHTML = items.map((it) => `
    <div class="cart-row">
      <div>
        <div style="font-weight: 700;">${escapeHtml(it.product_name)}</div>
        <div style="font-size: 0.8rem; color: var(--ink-secondary);">${escapeHtml(it.size)} / ${escapeHtml(it.color)} x ${it.qty}</div>
      </div>
      <span class="mono" style="font-weight: 700;">${formatRupiahUi(it.line_total)}</span>
    </div>
  `).join('');

  const shipBox = document.getElementById('shipmentInfoBox');
  if (ship && ship.tracking_no) {
    shipBox.innerHTML = `
      <div><strong>Metode:</strong> ${escapeHtml(ship.fulfillment_method)}</div>
      <div><strong>Kurir:</strong> ${escapeHtml(ship.courier)}</div>
      <div><strong>No. Resi / Bukti:</strong> <span class="mono">${escapeHtml(ship.tracking_no)}</span></div>
    `;
  } else if (ord.status === 'PENDING_PAYMENT') {
    shipBox.innerText = 'Menunggu pembayaran dan pencocokan mutasi (verifikasi email otomatis atau konfirmasi bendahara).';
  } else {
    shipBox.innerText = `Pesanan berstatus ${ord.status}.`;
  }

  const activePanel = document.getElementById('qrisActivePanel');
  const closedPanel = document.getElementById('qrisClosedPanel');
  const cancelBtn = document.getElementById('btnCancelOrder');
  const qrisCanvas = document.getElementById('qrisCanvas');

  if (orderCountdownTimer) {
    clearInterval(orderCountdownTimer);
    orderCountdownTimer = null;
  }

  if (ord.status === 'PENDING_PAYMENT' && qris) {
    activePanel.hidden = false;
    closedPanel.hidden = true;
    cancelBtn.hidden = false;

    document.getElementById('orderExpectedAmount').innerText = formatRupiahUi(ord.expected_amount);
    document.getElementById('qrisNoticeText').innerText = qris.qris_notice || '';

    const claimBtn = document.getElementById('btnClaimPaid');
    if (claimBtn) {
      claimBtn.disabled = false;
      claimBtn.innerText = 'Sudah Bayar (Beritahu Admin)';
    }
    const claimFeedback = document.getElementById('claimPaidFeedback');
    if (claimFeedback) claimFeedback.innerText = '';

    qrisCanvas.innerHTML = '';
    if (typeof window.qrcode !== 'undefined') {
      try {
        // Use qrcode-generator auto-version + M ECC so long ShopeePay QRIS payloads (>200 chars) never overflow.
        const qr = window.qrcode(0, 'M');
        qr.addData(qris.qris_payload, 'Byte');
        qr.make();
        qrisCanvas.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
      } catch (qrErr) {
        qrisCanvas.innerText = 'Gagal merender QRIS: ' + qrErr.message;
      }
    } else {
      qrisCanvas.innerText = 'Memuat generator QRIS...';
    }

    const expMs = new Date(ord.expires_at).getTime();
    const tick = () => {
      const rem = Math.max(0, Math.floor((expMs - Date.now()) / 1000));
      const hh = Math.floor(rem / 3600);
      const mm = String(Math.floor((rem % 3600) / 60)).padStart(2, '0');
      const ss = String(rem % 60).padStart(2, '0');
      const timeStr = hh > 0 ? `${String(hh).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
      document.getElementById('orderCountdown').innerText = `Sisa waktu: ${timeStr}`;
      if (rem <= 0) {
        clearInterval(orderCountdownTimer);
        orderCountdownTimer = null;
        fetchOrderStatus(currentOrderId, currentOrderToken);
      }
    };
    tick();
    orderCountdownTimer = setInterval(tick, 1000);
  } else {
    // Wipe QR canvas immediately so paid/expired/cancelled QR cannot be rescanned
    qrisCanvas.innerHTML = '';
    activePanel.hidden = true;
    closedPanel.hidden = false;
    cancelBtn.hidden = true;

    if (['PAID', 'IN_PRODUCTION', 'READY', 'SHIPPED', 'PICKED_UP', 'COMPLETED'].includes(ord.status)) {
      closedPanel.className = 'state-box';
      closedPanel.innerHTML = `<strong>Pembayaran Terverifikasi (${escapeHtml(ord.status)}).</strong> QRIS sekali pakai sudah ditutup.`;
    } else {
      closedPanel.className = 'state-box is-error';
      closedPanel.innerHTML = `<strong>Pesanan ${escapeHtml(ord.status)}.</strong> QRIS tidak lagi aktif. Silakan buat pesanan baru di <a href="index.html">Katalog</a>.`;
    }
  }
}

async function fetchOrderStatus(orderId, token) {
  const stateBox = document.getElementById('orderStateBox');
  stateBox.hidden = false;
  stateBox.className = 'state-box';
  stateBox.innerText = 'Memuat status pesanan terbaru...';

  try {
    const res = await API.post('get_order_status', { order_id: orderId, token });
    if (!res || res.status !== 'ok') {
      throw new Error((res && res.message) || 'Gagal mengambil data pesanan.');
    }
    currentOrderId = res.order.order_id;
    currentOrderToken = token;
    renderOrderToDom_(res);
  } catch (err) {
    document.getElementById('orderDetailSection').hidden = true;
    stateBox.hidden = false;
    stateBox.className = 'state-box is-error';
    stateBox.innerText = err.message;
  }
}

async function handleCancelOrder() {
  if (!currentOrderId || !currentOrderToken) return;
  if (!window.confirm(`Batalkan pesanan ${currentOrderId}? Kuota akan langsung dilepas kembali.`)) return;

  try {
    const res = await API.post('cancel_order', { order_id: currentOrderId, token: currentOrderToken });
    if (!res || res.status !== 'ok') {
      throw new Error((res && res.message) || 'Gagal membatalkan pesanan.');
    }
    await fetchOrderStatus(currentOrderId, currentOrderToken);
  } catch (err) {
    alert(err.message);
  }
}

async function handleClaimPaid() {
  if (!currentOrderId || !currentOrderToken) return;
  const btn = document.getElementById('btnClaimPaid');
  const msgEl = document.getElementById('claimPaidFeedback');
  if (btn) {
    btn.disabled = true;
    btn.innerText = 'Mengirim notifikasi...';
  }
  try {
    const res = await API.post('notify_order_paid', { order_id: currentOrderId, token: currentOrderToken });
    if (!res || res.status !== 'ok') {
      throw new Error((res && res.message) || 'Gagal mengirim notifikasi ke admin.');
    }
    if (btn) btn.innerText = 'Notifikasi Terkirim';
    if (msgEl) msgEl.innerText = res.message || 'Notifikasi berhasil dikirim ke admin.';
  } catch (err) {
    if (btn) {
      btn.disabled = false;
      btn.innerText = 'Sudah Bayar (Beritahu Admin)';
    }
    if (msgEl) msgEl.innerText = err.message;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  setupMobileNav();

  const frag = parseOrderFragment_();
  if (frag) {
    document.getElementById('lookupOrderId').value = frag.order_id;
    document.getElementById('lookupToken').value = frag.token;
    fetchOrderStatus(frag.order_id, frag.token);
  }

  document.getElementById('orderLookupForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const oid = document.getElementById('lookupOrderId').value.trim().toUpperCase();
    const tok = document.getElementById('lookupToken').value.trim();
    fetchOrderStatus(oid, tok);
  });

  document.getElementById('btnRefreshOrder').addEventListener('click', () => {
    if (currentOrderId && currentOrderToken) fetchOrderStatus(currentOrderId, currentOrderToken);
  });

  document.getElementById('btnCancelOrder').addEventListener('click', handleCancelOrder);
  const claimBtn = document.getElementById('btnClaimPaid');
  if (claimBtn) claimBtn.addEventListener('click', handleClaimPaid);

  document.getElementById('btnCopyOrderLink').addEventListener('click', async () => {
    const url = `${window.location.origin}${window.location.pathname}#order=${encodeURIComponent(currentOrderId)}&token=${encodeURIComponent(currentOrderToken)}`;
    try {
      await navigator.clipboard.writeText(url);
      document.getElementById('copyFeedback').innerText = 'Tautan pelacakan pribadi berhasil disalin.';
    } catch (e) {
      document.getElementById('copyFeedback').innerText = url;
    }
  });
});
