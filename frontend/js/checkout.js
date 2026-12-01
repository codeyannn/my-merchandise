/**
 * checkout.js
 * Buyer checkout validation, pickup toggle, and atomic order submission.
 */

let shippingZones = [];

function getCartItems_() {
  try {
    const raw = window.sessionStorage.getItem('PO_CART_V1');
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function renderCheckoutSummary_() {
  const cart = getCartItems_();
  const emptyBox = document.getElementById('checkoutEmptyBox');
  const layout = document.getElementById('checkoutLayout');

  if (cart.length === 0) {
    emptyBox.hidden = false;
    layout.hidden = true;
    return;
  }

  emptyBox.hidden = true;
  layout.hidden = false;

  const listEl = document.getElementById('checkoutItemsList');
  let subtotal = 0;
  listEl.innerHTML = cart.map((item) => {
    const line = item.unit_price * item.qty;
    subtotal += line;
    return `
      <div class="cart-row">
        <div>
          <div style="font-weight: 700;">${escapeHtml(item.product_name)}</div>
          <div style="font-size: 0.8rem; color: var(--ink-secondary);">${escapeHtml(item.size)} / ${escapeHtml(item.color)} x ${item.qty}</div>
        </div>
        <span class="mono" style="font-weight: 700;">${formatRupiahUi(line)}</span>
      </div>
    `;
  }).join('');

  const zoneId = document.getElementById('zoneSelect').value;
  const zone = shippingZones.find((z) => z.zone_id === zoneId);
  const shippingFee = zone ? (zone.pickup_flag ? 0 : Number(zone.flat_fee) || 0) : 0;

  document.getElementById('sumSubtotal').innerText = formatRupiahUi(subtotal);
  document.getElementById('sumShipping').innerText = formatRupiahUi(shippingFee);
  document.getElementById('sumEstimated').innerText = formatRupiahUi(subtotal + shippingFee);
}

function handleZoneChange_() {
  const zoneId = document.getElementById('zoneSelect').value;
  const zone = shippingZones.find((z) => z.zone_id === zoneId);
  const addrGroup = document.getElementById('addressGroup');
  const addrInput = document.getElementById('buyerAddress');

  const isPickup = Boolean(zone && zone.pickup_flag);
  addrGroup.hidden = isPickup;
  addrInput.required = !isPickup;
  renderCheckoutSummary_();
}

async function initCheckoutPage() {
  setupMobileNav();
  renderCheckoutSummary_();
  if (getCartItems_().length === 0) return;

  const zoneSelect = document.getElementById('zoneSelect');
  try {
    const res = await API.get('get_catalog_bundle');
    if (res && res.status === 'ok') {
      shippingZones = res.shipping_zones || [];
      zoneSelect.innerHTML = shippingZones.map((z) => {
        const feeText = z.pickup_flag ? 'Gratis (Ambil di Event)' : formatRupiahUi(z.flat_fee);
        return `<option value="${escapeHtml(z.zone_id)}">${escapeHtml(z.zone_name)} (${escapeHtml(feeText)})</option>`;
      }).join('');
      handleZoneChange_();
    }
  } catch (err) {
    zoneSelect.innerHTML = '<option value="">Gagal memuat zona ongkir</option>';
  }
}

async function handleCheckoutSubmit(e) {
  e.preventDefault();
  const errBox = document.getElementById('checkoutErrorBox');
  errBox.hidden = true;
  errBox.innerText = '';

  const cart = getCartItems_();
  if (cart.length === 0) {
    errBox.hidden = false;
    errBox.innerText = 'Keranjang belanja kosong.';
    return;
  }

  const fullName = document.getElementById('buyerName').value.trim();
  const whatsapp = document.getElementById('buyerWa').value.trim();
  const email = document.getElementById('buyerEmail').value.trim();
  const zoneId = document.getElementById('zoneSelect').value;
  const address = document.getElementById('buyerAddress').value.trim();
  const consent = document.getElementById('consentCheck').checked;

  if (!fullName || fullName.length < 2) {
    errBox.hidden = false;
    errBox.innerText = 'Nama lengkap wajib diisi (minimal 2 karakter).';
    return;
  }
  if (!/^(08|628)\d{8,12}$/.test(whatsapp.replace(/[\s\-().+]/g, ''))) {
    errBox.hidden = false;
    errBox.innerText = 'Nomor WhatsApp harus memakai format Indonesia (contoh: 081234567890).';
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    errBox.hidden = false;
    errBox.innerText = 'Format email tidak valid.';
    return;
  }
  const zone = shippingZones.find((z) => z.zone_id === zoneId);
  if (!zone) {
    errBox.hidden = false;
    errBox.innerText = 'Silakan pilih zona pengiriman.';
    return;
  }
  if (!zone.pickup_flag && address.length < 10) {
    errBox.hidden = false;
    errBox.innerText = 'Alamat pengiriman lengkap wajib diisi minimal 10 karakter.';
    return;
  }
  if (!consent) {
    errBox.hidden = false;
    errBox.innerText = 'Mohon centang persetujuan pemrosesan data pribadi (UU PDP No. 27/2022).';
    return;
  }

  const btn = document.getElementById('btnSubmitOrder');
  btn.disabled = true;
  btn.innerText = 'Memproses Pesanan & QRIS...';

  try {
    const res = await API.post('create_order', {
      customer: { full_name: fullName, whatsapp, email, address },
      zone_id: zoneId,
      items: cart.map((i) => ({ variant_id: i.variant_id, qty: i.qty })),
      consent_pdp: true
    });

    if (!res || res.status !== 'ok') {
      throw new Error((res && res.message) || 'Gagal membuat pesanan.');
    }

    window.sessionStorage.removeItem('PO_CART_V1');
    window.sessionStorage.removeItem('PO_CATALOG_SWR_V1');
    window.location.href = `order.html#order=${encodeURIComponent(res.order_id)}&token=${encodeURIComponent(res.token)}`;
  } catch (err) {
    errBox.hidden = false;
    errBox.innerText = err.message;
  } finally {
    btn.disabled = false;
    btn.innerText = 'Buat Pesanan & Tampilkan QRIS';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initCheckoutPage();
  document.getElementById('zoneSelect').addEventListener('change', handleZoneChange_);
  document.getElementById('checkoutForm').addEventListener('submit', handleCheckoutSubmit);
});
