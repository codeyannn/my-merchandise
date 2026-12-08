/**
 * catalog.js
 * Storefront catalog loader with sessionStorage SWR cache and local cart management.
 */

const CART_STORAGE_KEY = 'PO_CART_V1';
const CATALOG_SWR_KEY = 'PO_CATALOG_SWR_V1';
let catalogBundle = null;

function loadCart_() {
  try {
    const raw = window.sessionStorage.getItem(CART_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function saveCart_(cart) {
  window.sessionStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
}

function formatDateId_(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
}

function isCampaignOpen_(camp) {
  if (!camp || String(camp.status || '').toUpperCase() !== 'ACTIVE') return false;
  const now = Date.now();
  const s = new Date(camp.start_at).getTime();
  const e = new Date(camp.end_at).getTime();
  return !isNaN(s) && !isNaN(e) && now >= s && now <= e;
}

function renderCampaignHeader_(bundle) {
  const camp = bundle.campaign || {};
  const badge = document.getElementById('campaignStatusBadge');
  const titleEl = document.getElementById('campaignTitle');
  const periodEl = document.getElementById('campaignPeriodText');
  const payEl = document.getElementById('campaignPaymentText');
  const winEl = document.getElementById('campaignWindowText');

  if (titleEl && camp.title) titleEl.innerText = camp.title;
  if (periodEl) periodEl.innerText = `${formatDateId_(camp.start_at)} s.d. ${formatDateId_(camp.end_at)}`;
  if (payEl && camp.bank_name) payEl.innerText = camp.bank_name;
  const mins = Number(bundle.payment_window_minutes) || 1440;
  if (winEl) {
    winEl.innerText = mins >= 60 && mins % 60 === 0 ? `${mins / 60} jam` : `${mins} menit`;
  }

  if (badge) {
    const open = isCampaignOpen_(camp);
    badge.className = open ? 'badge badge-paid' : 'badge badge-err';
    badge.innerText = open ? 'PO DIBUKA' : 'PO DITUTUP';
  }
}

function renderProductsGrid_(bundle) {
  const grid = document.getElementById('productGrid');
  const stateBox = document.getElementById('catalogStateBox');
  const products = bundle.products || [];
  const variants = bundle.variants || [];
  const campaignOpen = isCampaignOpen_(bundle.campaign);

  if (products.length === 0) {
    grid.hidden = true;
    stateBox.hidden = false;
    stateBox.className = 'state-box';
    stateBox.innerText = 'Belum ada produk aktif pada kampanye PO ini. Admin dapat menambahkan produk melalui Portal Admin.';
    return;
  }

  stateBox.hidden = true;
  grid.hidden = false;
  grid.innerHTML = products.map((prod) => {
    const pVariants = variants.filter((v) => v.product_id === prod.product_id);
    const firstVar = pVariants[0] || {};
    const optionsHtml = pVariants.map((v) => {
      const label = `${v.size} / ${v.color} (${formatRupiahUi(v.price)}) - Sisa ${v.available}`;
      return `<option value="${escapeHtml(v.variant_id)}" ${v.available <= 0 ? 'disabled' : ''}>${escapeHtml(label)}</option>`;
    }).join('');

    const hasStock = pVariants.some((v) => v.available > 0);
    const selectId = `varSel_${escapeHtml(prod.product_id)}`;
    const qtyId = `qtyIn_${escapeHtml(prod.product_id)}`;

    return `
      <article class="win-card">
        <div class="win-bar">
          <h3 class="win-title">${escapeHtml(prod.name)}</h3>
          <span class="badge ${hasStock ? 'badge-info' : 'badge-err'}">${hasStock ? 'TERSEDIA' : 'HABIS'}</span>
        </div>
        <div class="product-media">
          ${renderProductMediaHtml(prod.image_url, prod.name)}
        </div>
        <div class="win-body">
          <p class="product-desc">${escapeHtml(prod.description || '')}</p>
          <div class="form-group">
            <label for="${selectId}" class="form-label">Pilih Varian &amp; Ukuran</label>
            <select id="${selectId}" class="form-control">
              ${optionsHtml || '<option value="">Belum ada varian</option>'}
            </select>
          </div>
          <div style="display: flex; gap: 10px; align-items: flex-end; flex-wrap: wrap;">
            <div style="width: 96px;">
              <label for="${qtyId}" class="form-label">Jumlah</label>
              <input id="${qtyId}" type="number" class="form-control mono" min="1" max="20" value="1">
            </div>
            <button
              type="button"
              class="btn btn-primary"
              style="flex: 1;"
              onclick="addToCartFromCard('${escapeHtml(prod.product_id)}')"
              ${!campaignOpen || !hasStock || !firstVar.variant_id ? 'disabled' : ''}
            >
              ${!campaignOpen ? 'PO Ditutup' : hasStock ? 'Tambah ke Keranjang' : 'Stok Habis'}
            </button>
          </div>
        </div>
      </article>
    `;
  }).join('');
}

function addToCartFromCard(productId) {
  if (!catalogBundle) return;
  const sel = document.getElementById(`varSel_${productId}`);
  const qtyEl = document.getElementById(`qtyIn_${productId}`);
  if (!sel || !sel.value) return;

  const variantId = sel.value;
  const qty = Math.max(1, parseInt(qtyEl ? qtyEl.value : '1', 10) || 1);
  const variant = (catalogBundle.variants || []).find((v) => v.variant_id === variantId);
  const product = (catalogBundle.products || []).find((p) => p.product_id === productId);
  if (!variant || variant.available <= 0) return;

  const cart = loadCart_();
  const existing = cart.find((item) => item.variant_id === variantId);
  const nextQty = (existing ? existing.qty : 0) + qty;
  if (nextQty > variant.available) {
    alert(`Jumlah melebihi sisa kuota varian ini (tersisa ${variant.available}).`);
    return;
  }

  if (existing) {
    existing.qty = nextQty;
  } else {
    cart.push({
      variant_id: variant.variant_id,
      product_name: product ? product.name : variant.sku,
      sku: variant.sku,
      size: variant.size,
      color: variant.color,
      unit_price: variant.price,
      qty: qty
    });
  }
  saveCart_(cart);
  renderCartPanel_();
}

function updateCartQty(variantId, delta) {
  const cart = loadCart_();
  const idx = cart.findIndex((i) => i.variant_id === variantId);
  if (idx === -1) return;

  const nextQty = cart[idx].qty + delta;
  if (nextQty <= 0) {
    cart.splice(idx, 1);
  } else {
    const variant = catalogBundle && (catalogBundle.variants || []).find((v) => v.variant_id === variantId);
    if (variant && nextQty > variant.available) {
      alert(`Maksimal stok tersedia: ${variant.available}.`);
      return;
    }
    cart[idx].qty = nextQty;
  }
  saveCart_(cart);
  renderCartPanel_();
}

function renderCartPanel_() {
  const cart = loadCart_();
  const emptyBox = document.getElementById('cartEmptyBox');
  const listEl = document.getElementById('cartItemsList');
  const sumEl = document.getElementById('cartSummaryBox');
  const countBadge = document.getElementById('cartCountBadge');
  const subtotalEl = document.getElementById('cartSubtotalText');

  const totalCount = cart.reduce((acc, i) => acc + i.qty, 0);
  countBadge.innerText = `${totalCount} item`;

  if (cart.length === 0) {
    emptyBox.hidden = false;
    listEl.hidden = true;
    sumEl.hidden = true;
    return;
  }

  emptyBox.hidden = true;
  listEl.hidden = false;
  sumEl.hidden = false;

  let subtotal = 0;
  listEl.innerHTML = cart.map((item) => {
    const line = item.unit_price * item.qty;
    subtotal += line;
    return `
      <div class="cart-row">
        <div>
          <div style="font-weight: 700; font-size: 0.9rem;">${escapeHtml(item.product_name)}</div>
          <div style="font-size: 0.8rem; color: var(--ink-secondary);">${escapeHtml(item.size)} / ${escapeHtml(item.color)} &bull; <span class="mono">${formatRupiahUi(item.unit_price)}</span></div>
        </div>
        <div class="qty-controls">
          <button type="button" class="qty-btn" aria-label="Kurangi jumlah ${escapeHtml(item.product_name)}" onclick="updateCartQty('${escapeHtml(item.variant_id)}', -1)">-</button>
          <span class="mono" style="min-width: 24px; text-align: center; font-weight: 700;">${item.qty}</span>
          <button type="button" class="qty-btn" aria-label="Tambah jumlah ${escapeHtml(item.product_name)}" onclick="updateCartQty('${escapeHtml(item.variant_id)}', 1)">+</button>
        </div>
      </div>
    `;
  }).join('');

  subtotalEl.innerText = formatRupiahUi(subtotal);
}

async function loadCatalog(forceRefresh) {
  const stateBox = document.getElementById('catalogStateBox');
  const grid = document.getElementById('productGrid');

  if (!forceRefresh) {
    try {
      const cached = window.sessionStorage.getItem(CATALOG_SWR_KEY);
      if (cached) {
        catalogBundle = JSON.parse(cached);
        renderCampaignHeader_(catalogBundle);
        renderProductsGrid_(catalogBundle);
      }
    } catch (e) {}
  } else {
    stateBox.hidden = false;
    stateBox.className = 'state-box';
    stateBox.innerText = 'Memuat ulang katalog dan kuota terbaru...';
    grid.hidden = true;
  }

  try {
    const res = await API.get('get_catalog_bundle');
    if (!res || res.status !== 'ok') {
      throw new Error((res && res.message) || 'Gagal memuat bundel katalog.');
    }
    catalogBundle = res;
    window.sessionStorage.setItem(CATALOG_SWR_KEY, JSON.stringify(res));
    renderCampaignHeader_(res);
    renderProductsGrid_(res);
  } catch (err) {
    if (!catalogBundle) {
      grid.hidden = true;
      stateBox.hidden = false;
      stateBox.className = 'state-box is-error';
      stateBox.innerHTML = `
        <div><strong>Gagal memuat katalog:</strong> ${escapeHtml(err.message)}</div>
        <div style="margin-top: 12px;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="loadCatalog(true)">Coba Muat Ulang</button>
        </div>
      `;
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  setupMobileNav();
  renderCartPanel_();
  loadCatalog(false);

  const btnRefresh = document.getElementById('btnRefreshCatalog');
  if (btnRefresh) {
    btnRefresh.addEventListener('click', () => loadCatalog(true));
  }
  const btnClear = document.getElementById('btnClearCart');
  if (btnClear) {
    btnClear.addEventListener('click', () => {
      saveCart_([]);
      renderCartPanel_();
    });
  }
});
