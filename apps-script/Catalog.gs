/**
 * Catalog.gs
 * Cached public catalog bundle (PUBLIC_CATALOG_V1) and Admin CRUD for campaign, products, variants, and zones.
 */

var PUBLIC_CATALOG_CACHE_KEY = 'PUBLIC_CATALOG_V1';
var PUBLIC_CATALOG_TTL_SEC = 600;

function invalidateCatalogCache_() {
  try {
    const cache = CacheService.getScriptCache();
    if (cache && typeof cache.remove === 'function') {
      cache.remove(PUBLIC_CATALOG_CACHE_KEY);
    }
  } catch (ignoreErr) {}
}

function getSettingsMap_(ss) {
  const sheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  const out = {
    payment_window_minutes: 1440,
    unique_code_min: 1,
    unique_code_max: 999
  };
  readRecords_(sheet).forEach(function (r) {
    const k = String(r.key || '').trim();
    if (k) out[k] = r.value;
  });
  return out;
}

/**
 * Returns campaign, active products, variants with live available quota, and active shipping zones.
 * Cached in ScriptCache RAM so storefront loads never hit Sheets on cache warm hits.
 */
function getCatalogBundle() {
  try {
    const cache = CacheService.getScriptCache();
    const cached = cache ? cache.get(PUBLIC_CATALOG_CACHE_KEY) : null;
    if (cached) {
      return JSON.parse(cached);
    }
  } catch (ignoreReadErr) {}

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const campaigns = readRecords_(ss.getSheetByName(SHEET_NAMES.CAMPAIGN));
  const activeCampaign = campaigns.find(function (c) {
    return String(c.status || '').toUpperCase().trim() === 'ACTIVE';
  }) || campaigns[0] || null;

  const products = readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCTS)).filter(function (p) {
    return p.is_active === true || String(p.is_active).toUpperCase() === 'TRUE';
  });
  const variants = readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCT_VARIANTS));
  const zones = readRecords_(ss.getSheetByName(SHEET_NAMES.SHIPPING_ZONES)).filter(function (z) {
    return z.is_active === true || String(z.is_active).toUpperCase() === 'TRUE';
  });
  const orders = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDERS));
  const orderItems = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDER_ITEMS));
  const settings = getSettingsMap_(ss);

  const availMap = calculateVariantAvailableQuota(variants, orders, orderItems, STATUS_HOLDS_QUOTA);

  const variantsWithQuota = variants.map(function (v) {
    const qInfo = availMap[v.variant_id] || { quota: Number(v.quota) || 0, held_qty: 0, available: Number(v.quota) || 0 };
    return {
      variant_id: v.variant_id,
      product_id: v.product_id,
      sku: v.sku,
      size: v.size,
      color: v.color,
      price: Number(v.price) || 0,
      quota: qInfo.quota,
      available: qInfo.available
    };
  });

  const bundle = {
    status: 'ok',
    generated_at: new Date().toISOString(),
    campaign: activeCampaign ? {
      campaign_id: activeCampaign.campaign_id,
      title: activeCampaign.title,
      start_at: activeCampaign.start_at,
      end_at: activeCampaign.end_at,
      bank_name: activeCampaign.bank_name,
      account_holder: activeCampaign.account_holder,
      status: activeCampaign.status
    } : null,
    payment_window_minutes: parseInt(settings.payment_window_minutes, 10) || 1440,
    products: products.map(function (p) {
      return {
        product_id: p.product_id,
        campaign_id: p.campaign_id,
        name: p.name,
        description: p.description,
        image_url: p.image_url
      };
    }),
    variants: variantsWithQuota,
    shipping_zones: zones.map(function (z) {
      return {
        zone_id: z.zone_id,
        zone_name: z.zone_name,
        pickup_flag: z.pickup_flag === true || String(z.pickup_flag).toUpperCase() === 'TRUE',
        flat_fee: Number(z.flat_fee) || 0
      };
    })
  };

  try {
    const cache = CacheService.getScriptCache();
    if (cache) {
      cache.put(PUBLIC_CATALOG_CACHE_KEY, JSON.stringify(bundle), PUBLIC_CATALOG_TTL_SEC);
    }
  } catch (ignoreWriteErr) {}

  return bundle;
}

function saveCampaignAdmin(idToken, data) {
  const admin = requireAdmin_(idToken);
  const input = (data && data.campaign) || data || {};
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGN);
  const records = readRecords_(sheet);
  if (records.length === 0) throw new Error('Data kampanye belum tersedia.');

  const target = records[0];
  const hMap = getHeaderMap_(sheet);
  const rowIdx = target._rowIndex;
  const oldSnap = JSON.stringify({ title: target.title, status: target.status, start_at: target.start_at, end_at: target.end_at });

  const updates = [
    target.campaign_id,
    sanitizeSpreadsheetFormula(input.title !== undefined ? input.title : target.title),
    input.start_at !== undefined ? String(input.start_at) : target.start_at,
    input.end_at !== undefined ? String(input.end_at) : target.end_at,
    sanitizeSpreadsheetFormula(input.bank_name !== undefined ? input.bank_name : target.bank_name),
    sanitizeSpreadsheetFormula(input.account_no !== undefined ? input.account_no : target.account_no),
    sanitizeSpreadsheetFormula(input.account_holder !== undefined ? input.account_holder : target.account_holder),
    String(input.status !== undefined ? input.status : target.status).toUpperCase().trim()
  ];

  sheet.getRange(rowIdx, 1, 1, updates.length).setValues([updates]);
  if (input.payment_window_minutes !== undefined) {
    const mins = Math.max(5, Math.min(1440, parseInt(input.payment_window_minutes, 10) || 1440));
    const setSheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
    const sRecords = readRecords_(setSheet);
    const winRec = sRecords.find(function (s) { return s.key === 'payment_window_minutes'; });
    if (winRec) {
      setSheet.getRange(winRec._rowIndex, 2).setValue(String(mins));
    }
  }

  appendAuditLog_(ss, admin.email, 'UPDATE_CAMPAIGN', 'CAMPAIGN', target.campaign_id, oldSnap, JSON.stringify(updates), input.reason || 'Admin update campaign');
  SpreadsheetApp.flush();
  invalidateCatalogCache_();
  return { status: 'ok', campaign_id: target.campaign_id };
}

function saveProductVariantAdmin(idToken, data) {
  const admin = requireAdmin_(idToken);
  const payload = data || {};
  const mode = String(payload.mode || 'update_variant').toLowerCase().trim();
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (mode === 'update_variant' || mode === 'create_variant') {
      const vSheet = ss.getSheetByName(SHEET_NAMES.PRODUCT_VARIANTS);
      const variants = readRecords_(vSheet);
      const orders = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDERS));
      const orderItems = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDER_ITEMS));
      const availMap = calculateVariantAvailableQuota(variants, orders, orderItems, STATUS_HOLDS_QUOTA);

      const d = payload.data || payload;
      const price = Math.max(100, Math.round(Number(d.price) || 0));
      const quota = Math.max(0, parseInt(d.quota, 10) || 0);

      if (mode === 'update_variant') {
        const existing = variants.find(function (v) { return v.variant_id === d.variant_id; });
        if (!existing) throw new Error('Varian tidak ditemukan: ' + d.variant_id);
        const held = (availMap[existing.variant_id] && availMap[existing.variant_id].held_qty) || 0;
        if (quota < held) {
          throw new Error('Kuota baru (' + quota + ') tidak boleh lebih kecil dari stok yang sedang tertahan/terjual (' + held + ').');
        }
        const newRow = [
          existing.variant_id,
          existing.product_id,
          sanitizeSpreadsheetFormula(d.sku !== undefined ? d.sku : existing.sku),
          sanitizeSpreadsheetFormula(d.size !== undefined ? d.size : existing.size),
          sanitizeSpreadsheetFormula(d.color !== undefined ? d.color : existing.color),
          price,
          quota
        ];
        vSheet.getRange(existing._rowIndex, 1, 1, newRow.length).setValues([newRow]);
        appendAuditLog_(ss, admin.email, 'UPDATE_VARIANT', 'PRODUCT_VARIANTS', existing.variant_id, JSON.stringify({ price: existing.price, quota: existing.quota }), JSON.stringify({ price: price, quota: quota }), d.reason || 'Admin update variant');
      } else {
        const newId = 'VAR-' + Utilities.getUuid().substring(0, 6).toUpperCase();
        const newRow = [
          newId,
          String(d.product_id || 'PRD-001').trim(),
          sanitizeSpreadsheetFormula(d.sku || newId),
          sanitizeSpreadsheetFormula(d.size || 'All Size'),
          sanitizeSpreadsheetFormula(d.color || 'Default'),
          price,
          quota
        ];
        appendRowsBatch_(vSheet, [newRow]);
        appendAuditLog_(ss, admin.email, 'CREATE_VARIANT', 'PRODUCT_VARIANTS', newId, '', JSON.stringify(newRow), d.reason || 'Admin create variant');
      }
    } else if (mode === 'update_product') {
      const pSheet = ss.getSheetByName(SHEET_NAMES.PRODUCTS);
      const products = readRecords_(pSheet);
      const d = payload.data || payload;
      const existing = products.find(function (p) { return p.product_id === d.product_id; });
      if (!existing) throw new Error('Produk tidak ditemukan: ' + d.product_id);
      const newRow = [
        existing.product_id,
        existing.campaign_id,
        sanitizeSpreadsheetFormula(d.name !== undefined ? d.name : existing.name),
        sanitizeSpreadsheetFormula(d.description !== undefined ? d.description : existing.description),
        String(d.image_url !== undefined ? d.image_url : existing.image_url).trim(),
        d.is_active !== undefined ? Boolean(d.is_active) : existing.is_active
      ];
      pSheet.getRange(existing._rowIndex, 1, 1, newRow.length).setValues([newRow]);
      appendAuditLog_(ss, admin.email, 'UPDATE_PRODUCT', 'PRODUCTS', existing.product_id, existing.name, newRow[2], d.reason || 'Admin update product');
    } else if (mode === 'update_zone') {
      const zSheet = ss.getSheetByName(SHEET_NAMES.SHIPPING_ZONES);
      const zones = readRecords_(zSheet);
      const d = payload.data || payload;
      const existing = zones.find(function (z) { return z.zone_id === d.zone_id; });
      if (!existing) throw new Error('Zona ongkir tidak ditemukan.');
      const isPickup = d.pickup_flag !== undefined ? Boolean(d.pickup_flag) : (existing.pickup_flag === true || String(existing.pickup_flag).toUpperCase() === 'TRUE');
      const fee = isPickup ? 0 : Math.max(0, Math.round(Number(d.flat_fee !== undefined ? d.flat_fee : existing.flat_fee) || 0));
      const newRow = [
        existing.zone_id,
        sanitizeSpreadsheetFormula(d.zone_name !== undefined ? d.zone_name : existing.zone_name),
        isPickup,
        fee,
        d.is_active !== undefined ? Boolean(d.is_active) : existing.is_active
      ];
      zSheet.getRange(existing._rowIndex, 1, 1, newRow.length).setValues([newRow]);
      appendAuditLog_(ss, admin.email, 'UPDATE_ZONE', 'SHIPPING_ZONES', existing.zone_id, String(existing.flat_fee), String(fee), d.reason || 'Admin update zone');
    } else {
      throw new Error('Mode CRUD katalog tidak valid: ' + mode);
    }

    SpreadsheetApp.flush();
    invalidateCatalogCache_();
    return { status: 'ok' };
  } finally {
    lock.releaseLock();
  }
}
