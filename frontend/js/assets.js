/**
 * assets.js
 * Hand-crafted retro pixel-art SVG product illustrations in Navy & Periwinkle (#1A3152, #DCE7F7).
 * Explicitly labeled as [CONTOH PRODUK] placeholders per antislop R-23 until real photos are set.
 */

const PRODUCT_PIXEL_SVGS = {
  'assets://PRD-001': `<svg viewBox="0 0 320 240" width="320" height="240" role="img" aria-label="Ilustrasi contoh produk Kaos Oversize Official Merch">
    <rect width="320" height="240" fill="#F1EDE2"/>
    <rect x="16" y="16" width="288" height="208" fill="#FAF8F2" stroke="#1A3152" stroke-width="4"/>
    <path d="M96 64 L124 48 L142 60 L178 60 L196 48 L224 64 L252 100 L224 120 L212 106 L212 192 L108 192 L108 106 L96 120 L68 100 Z" fill="#1E4072" stroke="#1A3152" stroke-width="4" stroke-linejoin="miter"/>
    <rect x="136" y="96" width="48" height="36" fill="#DCE7F7" stroke="#1A3152" stroke-width="3"/>
    <rect x="148" y="108" width="24" height="12" fill="#1A3152"/>
  </svg>`,
  'assets://PRD-002': `<svg viewBox="0 0 320 240" width="320" height="240" role="img" aria-label="Ilustrasi contoh produk Hoodie Boxy Merch">
    <rect width="320" height="240" fill="#F1EDE2"/>
    <rect x="16" y="16" width="288" height="208" fill="#FAF8F2" stroke="#1A3152" stroke-width="4"/>
    <path d="M124 44 L196 44 L208 64 L248 96 L224 128 L210 112 L210 196 L110 196 L110 112 L96 128 L72 96 L112 64 Z" fill="#DCE7F7" stroke="#1A3152" stroke-width="4" stroke-linejoin="miter"/>
    <rect x="138" y="44" width="44" height="24" fill="#FAF8F2" stroke="#1A3152" stroke-width="3"/>
    <rect x="128" y="140" width="64" height="36" fill="#FFFFFF" stroke="#1A3152" stroke-width="3"/>
  </svg>`,
  'assets://PRD-003': `<svg viewBox="0 0 320 240" width="320" height="240" role="img" aria-label="Ilustrasi contoh produk Tote Bag Kanvas">
    <rect width="320" height="240" fill="#F1EDE2"/>
    <rect x="16" y="16" width="288" height="208" fill="#FAF8F2" stroke="#1A3152" stroke-width="4"/>
    <path d="M126 88 L126 52 L194 52 L194 88" fill="none" stroke="#1A3152" stroke-width="6"/>
    <rect x="96" y="88" width="128" height="108" fill="#1E4072" stroke="#1A3152" stroke-width="4"/>
    <rect x="120" y="114" width="80" height="44" fill="#DCE7F7" stroke="#1A3152" stroke-width="3"/>
  </svg>`,
  'assets://PRD-004': `<svg viewBox="0 0 320 240" width="320" height="240" role="img" aria-label="Ilustrasi contoh produk Sticker Pack Vinyl">
    <rect width="320" height="240" fill="#F1EDE2"/>
    <rect x="16" y="16" width="288" height="208" fill="#FAF8F2" stroke="#1A3152" stroke-width="4"/>
    <rect x="74" y="62" width="84" height="58" fill="#DCE7F7" stroke="#1A3152" stroke-width="4"/>
    <rect x="168" y="54" width="78" height="72" fill="#1E4072" stroke="#1A3152" stroke-width="4"/>
    <rect x="92" y="132" width="136" height="54" fill="#FFFFFF" stroke="#1A3152" stroke-width="4"/>
    <rect x="108" y="148" width="104" height="22" fill="#DCE7F7"/>
  </svg>`
};

function renderProductMediaHtml(imageUrl, productName) {
  const safeName = String(productName || 'Produk').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (imageUrl && PRODUCT_PIXEL_SVGS[imageUrl]) {
    return `${PRODUCT_PIXEL_SVGS[imageUrl]}<span class="media-tag">[CONTOH PRODUK]</span>`;
  }
  if (imageUrl && /^https?:\/\//i.test(imageUrl)) {
    const safeUrl = imageUrl.replace(/"/g, '&quot;');
    return `<img src="${safeUrl}" alt="${safeName}" width="320" height="240" loading="lazy">`;
  }
  return `${PRODUCT_PIXEL_SVGS['assets://PRD-001']}<span class="media-tag">[CONTOH PRODUK]</span>`;
}
