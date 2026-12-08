/**
 * Orders.gs
 * Atomic checkout (LockService + flush), unique code 1..999, EMVCo Dynamic QRIS ShopeePay Merchant,
 * anti-IDOR order status lookup, and buyer self-cancellation.
 */

function buildOrderDynamicQris_(expectedAmount, campaign) {
  const staticQris = getSecureProp_('QRIS_STATIC_PAYLOAD', '');
  const fallbackStatic =
    '00020101021126570011ID.DANA.WWW011893600915000000000102150000000000000010303UMI51440014ID.CO.QRIS.WWW0215ID00000000000010303UMI5204839853033605802ID5919OFFICIAL MERCH EVENT6007BANDUNG6105401546304';
  const isLive = Boolean(staticQris && staticQris.indexOf('5802ID') !== -1);
  const qrisString = generateDynamicQrisPayload(isLive ? staticQris : fallbackStatic, expectedAmount);

  return {
    merchant_name: (campaign && campaign.account_holder) || 'Official Merch Event',
    payment_label: (campaign && campaign.bank_name) || 'QRIS ShopeePay Merchant',
    qris_payload: qrisString,
    amount: expectedAmount,
    qris_mode: isLive ? 'LIVE_DYNAMIC_QRIS' : 'PREVIEW_NOT_CONFIGURED',
    qris_notice: isLive
      ? 'Pindai QRIS ShopeePay Merchant ini via GoPay, DANA, OVO, SeaBank, atau m-Banking. Nominal unik sudah terisi otomatis.'
      : 'QRIS_STATIC_PAYLOAD belum diisi di ScriptProperties GAS. QR ini berada dalam mode preview untuk pengujian.'
  };
}

/**
 * Creates a new pre-order atomically inside ScriptLock to prevent overselling and nominal collisions.
 */
function createOrder(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const now = new Date();

    const campaigns = readRecords_(ss.getSheetByName(SHEET_NAMES.CAMPAIGN));
    const campaign = campaigns.find(function (c) {
      return String(c.status || '').toUpperCase().trim() === 'ACTIVE';
    }) || campaigns[0];

    const variants = readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCT_VARIANTS));
    const zones = readRecords_(ss.getSheetByName(SHEET_NAMES.SHIPPING_ZONES));
    const orders = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDERS));
    const orderItems = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDER_ITEMS));
    const settings = getSettingsMap_(ss);

    const variantsById = {};
    variants.forEach(function (v) { variantsById[v.variant_id] = v; });
    const zonesById = {};
    zones.forEach(function (z) { zonesById[z.zone_id] = z; });

    const check = validateCheckoutPayload(payload, campaign, zonesById, variantsById, now);
    if (!check.ok) {
      throw new Error(check.error);
    }
    const clean = check.value;

    // Always compute live remaining quota inside the lock directly from Google Sheets
    const availMap = calculateVariantAvailableQuota(variants, orders, orderItems, STATUS_HOLDS_QUOTA);
    for (let i = 0; i < clean.items.length; i++) {
      const it = clean.items[i];
      const info = availMap[it.variant_id];
      if (!info || info.available < it.qty) {
        throw new Error(
          'QUOTA_EXCEEDED: Stok varian ' + (variantsById[it.variant_id].sku || it.variant_id) +
          ' tersisa ' + (info ? info.available : 0) + ', tidak cukup untuk jumlah ' + it.qty + '.'
        );
      }
    }

    const pendingAmounts = orders
      .filter(function (o) { return String(o.status || '').toUpperCase().trim() === 'PENDING_PAYMENT'; })
      .map(function (o) { return Number(o.expected_amount) || 0; });

    const alloc = allocateUniqueOrderCode(
      clean.base_amount,
      pendingAmounts,
      settings.unique_code_min,
      settings.unique_code_max
    );

    const windowMinutes = Math.max(5, parseInt(settings.payment_window_minutes, 10) || 1440);
    const expiresAt = new Date(now.getTime() + windowMinutes * 60 * 1000);
    const orderId = 'ORD-' + Utilities.getUuid().substring(0, 8).toUpperCase();
    const customerId = 'CUS-' + Utilities.getUuid().substring(0, 8).toUpperCase();
    const rawToken = generateOrderToken_();
    const tokenHash = hashOrderToken_(rawToken);

    const custRow = [
      customerId,
      clean.customer.full_name,
      clean.customer.whatsapp,
      clean.customer.email,
      clean.customer.address,
      true,
      now.toISOString()
    ];

    const orderRow = [
      orderId,
      customerId,
      clean.zone.zone_id,
      clean.subtotal,
      clean.shipping_fee,
      alloc.unique_code,
      alloc.expected_amount,
      'PENDING_PAYMENT',
      tokenHash,
      now.toISOString(),
      expiresAt.toISOString(),
      ''
    ];

    const itemRows = clean.items.map(function (it, idx) {
      return [
        'OIT-' + orderId.slice(4) + '-' + (idx + 1),
        orderId,
        it.variant_id,
        it.qty,
        it.unit_price,
        it.line_total
      ];
    });

    appendRowsBatch_(ss.getSheetByName(SHEET_NAMES.CUSTOMERS), [custRow]);
    appendRowsBatch_(ss.getSheetByName(SHEET_NAMES.ORDERS), [orderRow]);
    appendRowsBatch_(ss.getSheetByName(SHEET_NAMES.ORDER_ITEMS), itemRows);

    // Flush writes before releasing ScriptLock so concurrent checkouts immediately see held quota
    SpreadsheetApp.flush();
    invalidateCatalogCache_();

    const qris = buildOrderDynamicQris_(alloc.expected_amount, campaign);

    return {
      status: 'ok',
      order_id: orderId,
      token: rawToken,
      order_status: 'PENDING_PAYMENT',
      subtotal: clean.subtotal,
      shipping_fee: clean.shipping_fee,
      unique_code: alloc.unique_code,
      expected_amount: alloc.expected_amount,
      formatted_expected_amount: formatRupiah(alloc.expected_amount),
      created_at: now.toISOString(),
      expires_at: expiresAt.toISOString(),
      payment_window_minutes: windowMinutes,
      zone_name: clean.zone.zone_name,
      is_pickup: clean.is_pickup,
      qris: qris
    };
  } finally {
    lock.releaseLock();
  }
}

function findAuthorizedOrder_(ss, orderId, rawToken) {
  const oid = String(orderId || '').trim().toUpperCase();
  const tok = String(rawToken || '').trim();
  if (!oid || !tok) {
    throw new Error('Unauthorized: order_id dan token akses wajib disertakan.');
  }

  const ordersSheet = ss.getSheetByName(SHEET_NAMES.ORDERS);
  const orders = readRecords_(ordersSheet);
  const order = orders.find(function (o) {
    return String(o.order_id || '').toUpperCase().trim() === oid;
  });

  if (!order) {
    throw new Error('Not Found: Pesanan tidak ditemukan.');
  }

  const candidateHash = hashOrderToken_(tok);
  if (!constantTimeEqual_(candidateHash, String(order.token_hash || ''))) {
    throw new Error('Unauthorized: Token akses pesanan tidak valid.');
  }
  return { order: order, ordersSheet: ordersSheet };
}

/**
 * Returns buyer-safe order status, items, shipment info, and single-use QRIS (only while PENDING_PAYMENT).
 */
function getOrderStatus(orderId, rawToken) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const found = findAuthorizedOrder_(ss, orderId, rawToken);
  const order = found.order;
  let status = String(order.status || '').toUpperCase().trim();

  if (status === 'PENDING_PAYMENT' && order.expires_at) {
    const expMs = new Date(order.expires_at).getTime();
    if (!isNaN(expMs) && Date.now() > expMs) {
      const hMap = getHeaderMap_(found.ordersSheet);
      found.ordersSheet.getRange(order._rowIndex, hMap.status + 1).setValue('EXPIRED');
      appendAuditLog_(ss, 'SYSTEM_EXPIRY', 'AUTO_EXPIRE_ON_READ', 'ORDERS', order.order_id, 'PENDING_PAYMENT', 'EXPIRED', 'Melewati batas waktu pembayaran');
      SpreadsheetApp.flush();
      invalidateCatalogCache_();
      status = 'EXPIRED';
    }
  }

  const campaigns = readRecords_(ss.getSheetByName(SHEET_NAMES.CAMPAIGN));
  const campaign = campaigns[0] || {};
  const products = readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCTS));
  const variants = readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCT_VARIANTS));
  const zones = readRecords_(ss.getSheetByName(SHEET_NAMES.SHIPPING_ZONES));
  const orderItems = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDER_ITEMS)).filter(function (it) {
    return it.order_id === order.order_id;
  });
  const shipments = readRecords_(ss.getSheetByName(SHEET_NAMES.SHIPMENTS)).filter(function (s) {
    return s.order_id === order.order_id;
  });

  const prodById = {};
  products.forEach(function (p) { prodById[p.product_id] = p; });
  const varById = {};
  variants.forEach(function (v) { varById[v.variant_id] = v; });
  const zone = zones.find(function (z) { return z.zone_id === order.zone_id; }) || {};

  const itemsDetail = orderItems.map(function (it) {
    const v = varById[it.variant_id] || {};
    const p = prodById[v.product_id] || {};
    return {
      variant_id: it.variant_id,
      sku: v.sku || '',
      product_name: p.name || it.variant_id,
      size: v.size || '',
      color: v.color || '',
      qty: Number(it.qty) || 0,
      unit_price: Number(it.unit_price) || 0,
      line_total: Number(it.line_total) || 0
    };
  });

  const ship = shipments[0] || null;
  const expectedAmount = Number(order.expected_amount) || 0;

  return {
    status: 'ok',
    order: {
      order_id: order.order_id,
      status: status,
      subtotal: Number(order.subtotal) || 0,
      shipping_fee: Number(order.shipping_fee) || 0,
      unique_code: Number(order.unique_code) || 0,
      expected_amount: expectedAmount,
      formatted_expected_amount: formatRupiah(expectedAmount),
      zone_name: zone.zone_name || order.zone_id,
      is_pickup: zone.pickup_flag === true || String(zone.pickup_flag).toUpperCase() === 'TRUE',
      created_at: order.created_at,
      expires_at: order.expires_at,
      paid_at: order.paid_at || ''
    },
    items: itemsDetail,
    shipment: ship ? {
      fulfillment_method: ship.fulfillment_method,
      courier: ship.courier,
      tracking_no: ship.tracking_no,
      shipped_at: ship.shipped_at,
      picked_up_at: ship.picked_up_at
    } : null,
    qris: status === 'PENDING_PAYMENT' ? buildOrderDynamicQris_(expectedAmount, campaign) : null
  };
}

/**
 * Allows buyer to self-cancel only while status is PENDING_PAYMENT, freeing quota immediately.
 */
function cancelOrderByBuyer(orderId, rawToken) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const found = findAuthorizedOrder_(ss, orderId, rawToken);
    const currentStatus = String(found.order.status || '').toUpperCase().trim();
    const trans = validateOrderTransition(currentStatus, 'CANCELLED');
    if (!trans.ok) {
      throw new Error(trans.error);
    }

    const hMap = getHeaderMap_(found.ordersSheet);
    found.ordersSheet.getRange(found.order._rowIndex, hMap.status + 1).setValue('CANCELLED');
    appendAuditLog_(ss, 'BUYER', 'BUYER_CANCEL', 'ORDERS', found.order.order_id, currentStatus, 'CANCELLED', 'Dibatalkan oleh pembeli');
    SpreadsheetApp.flush();
    invalidateCatalogCache_();

    return { status: 'ok', order_id: found.order.order_id, order_status: 'CANCELLED' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Lets a buyer notify admins via email once they finish paying QRIS (rate-limited 1x per 6 hours).
 */
function notifyOrderPaymentClaimed(orderId, rawToken) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const found = findAuthorizedOrder_(ss, orderId, rawToken);
  const order = found.order;
  const status = String(order.status || '').toUpperCase().trim();

  if (['PAID', 'IN_PRODUCTION', 'READY', 'SHIPPED', 'PICKED_UP', 'COMPLETED'].indexOf(status) !== -1) {
    return { status: 'ok', already_paid: true, message: 'Pembayaran pesanan ini sudah terkonfirmasi.' };
  }
  if (status !== 'PENDING_PAYMENT' && status !== 'EXPIRED') {
    throw new Error('Pesanan berstatus ' + status + ' tidak dapat dikonfirmasi.');
  }

  const cacheKey = 'CLAIM_NOTIF_' + order.order_id;
  const cache = typeof CacheService !== 'undefined' && CacheService.getScriptCache ? CacheService.getScriptCache() : null;
  if (cache && cache.get(cacheKey)) {
    return {
      status: 'ok',
      notified: false,
      already_notified: true,
      message: 'Notifikasi sudah dikirim ke admin. Mohon tunggu konfirmasi pembayaran.'
    };
  }

  const customers = readRecords_(ss.getSheetByName(SHEET_NAMES.CUSTOMERS));
  const cust = customers.find(function (c) { return c.customer_id === order.customer_id; }) || {};
  const mailRes = typeof sendAdminPaymentClaimEmail_ === 'function'
    ? sendAdminPaymentClaimEmail_(ss, order, cust)
    : { sent: false, error: 'Fungsi pengirim email tidak tersedia.' };

  if (cache && mailRes.sent) {
    cache.put(cacheKey, '1', 21600);
  }

  appendAuditLog_(
    ss,
    'BUYER',
    'BUYER_CLAIM_PAID',
    'ORDERS',
    order.order_id,
    status,
    status,
    'Klaim sudah bayar QRIS (email_sent=' + Boolean(mailRes.sent) + ')'
  );
  SpreadsheetApp.flush();

  return {
    status: 'ok',
    notified: Boolean(mailRes.sent),
    already_notified: false,
    message: mailRes.sent
      ? 'Notifikasi berhasil dikirim ke admin. Admin akan segera mengecek dan mengonfirmasi pesananmu.'
      : 'Klaim dicatat, namun pengiriman email admin terkendala: ' + (mailRes.error || 'MailApp error')
  };
}
