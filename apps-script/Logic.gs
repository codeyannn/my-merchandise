/**
 * Logic.gs
 * Pure domain logic (zero GAS runtime dependencies) for PreOrderMerchApp.
 * Tested deterministically via Node.js in tests/logic.test.js.
 */

var ORDER_STATUS_LIST = [
  'PENDING_PAYMENT',
  'PAID',
  'IN_PRODUCTION',
  'READY',
  'SHIPPED',
  'PICKED_UP',
  'COMPLETED',
  'EXPIRED',
  'CANCELLED',
  'REFUNDED'
];

var STATUS_HOLDS_QUOTA = {
  PENDING_PAYMENT: true,
  PAID: true,
  IN_PRODUCTION: true,
  READY: true,
  SHIPPED: true,
  PICKED_UP: true,
  COMPLETED: true,
  EXPIRED: false,
  CANCELLED: false,
  REFUNDED: false
};

var ORDER_TRANSITIONS = {
  PENDING_PAYMENT: ['PAID', 'EXPIRED', 'CANCELLED'],
  EXPIRED: ['PAID'],
  PAID: ['IN_PRODUCTION', 'REFUNDED'],
  IN_PRODUCTION: ['READY', 'REFUNDED'],
  READY: ['SHIPPED', 'PICKED_UP'],
  SHIPPED: ['COMPLETED'],
  PICKED_UP: ['COMPLETED'],
  COMPLETED: [],
  CANCELLED: [],
  REFUNDED: []
};

function formatRupiah(amount) {
  const num = Math.round(Number(amount) || 0);
  const sign = num < 0 ? '-' : '';
  const digits = Math.abs(num).toString().split('');
  let out = '';
  for (let i = digits.length - 1, k = 0; i >= 0; i--, k++) {
    if (k > 0 && k % 3 === 0) out = '.' + out;
    out = digits[i] + out;
  }
  return sign + 'Rp ' + out;
}

function sanitizeSpreadsheetFormula(val) {
  const str = String(val === undefined || val === null ? '' : val).trim();
  if (!str) return '';
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

function escapeCsvCell(val) {
  let str = String(val === undefined || val === null ? '' : val);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = "'" + str;
  }
  return '"' + str.replace(/"/g, '""') + '"';
}

function isValidIndonesianWhatsApp(phone) {
  const clean = String(phone || '').replace(/[\s\-().+]/g, '');
  return /^(08|628)\d{8,12}$/.test(clean);
}

function isValidEmail(email) {
  const str = String(email || '').trim();
  if (!str || str.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(str);
}

function validateOrderTransition(fromStatus, toStatus) {
  const from = String(fromStatus || '').toUpperCase().trim();
  const to = String(toStatus || '').toUpperCase().trim();
  const allowed = ORDER_TRANSITIONS[from];
  if (!allowed || allowed.indexOf(to) === -1) {
    return {
      ok: false,
      error: 'Transisi status tidak diizinkan: ' + (from || 'UNKNOWN') + ' -> ' + (to || 'UNKNOWN')
    };
  }
  return { ok: true };
}

/**
 * Computes remaining available quota per variant using:
 * available = quota - sum(qty for orders whose status holds quota).
 */
function calculateVariantAvailableQuota(variants, orders, orderItems, statusHoldsMap) {
  const holdsMap = statusHoldsMap || STATUS_HOLDS_QUOTA;
  const orderStatusById = {};
  (orders || []).forEach(function (ord) {
    const oid = String(ord.order_id || '').trim();
    if (oid) orderStatusById[oid] = String(ord.status || '').toUpperCase().trim();
  });

  const heldByVariant = {};
  (orderItems || []).forEach(function (item) {
    const oid = String(item.order_id || '').trim();
    const vid = String(item.variant_id || '').trim();
    const qty = parseInt(item.qty, 10) || 0;
    const st = orderStatusById[oid] || '';
    if (vid && qty > 0 && holdsMap[st] === true) {
      heldByVariant[vid] = (heldByVariant[vid] || 0) + qty;
    }
  });

  const result = {};
  (variants || []).forEach(function (v) {
    const vid = String(v.variant_id || '').trim();
    const quota = Math.max(0, parseInt(v.quota, 10) || 0);
    const held = heldByVariant[vid] || 0;
    result[vid] = {
      variant_id: vid,
      quota: quota,
      held_qty: held,
      available: Math.max(0, quota - held)
    };
  });
  return result;
}

/**
 * Allocates the smallest unique code in [minCode..maxCode] such that
 * (baseAmount + unique_code) does not collide with any active PENDING_PAYMENT order.
 */
function allocateUniqueOrderCode(baseAmount, pendingExpectedAmounts, minCode, maxCode) {
  const base = Math.round(Number(baseAmount) || 0);
  const low = Math.max(1, parseInt(minCode, 10) || 1);
  const high = Math.max(low, parseInt(maxCode, 10) || 999);
  const used = new Set();

  (pendingExpectedAmounts || []).forEach(function (amt) {
    const n = Math.round(Number(amt) || 0);
    if (n > 0) used.add(n);
  });

  for (let code = low; code <= high; code++) {
    const candidate = base + code;
    if (!used.has(candidate)) {
      return {
        base_amount: base,
        unique_code: code,
        expected_amount: candidate
      };
    }
  }

  throw new Error(
    'UNIQUE_CODE_EXHAUSTED: Seluruh variasi kode unik (' + low + '-' + high + ') untuk nominal ini sedang dipakai. Silakan coba beberapa saat lagi.'
  );
}

/**
 * Computes ISO/IEC 13239 CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) for EMVCo QRIS Tag 63.
 */
function computeCrc16Ccitt(str) {
  let crc = 0xffff;
  const input = String(str || '');
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Converts a static EMVCo QRIS string into dynamic (010212) with locked Tag 54 amount and Tag 63 CRC-16.
 */
function generateDynamicQrisPayload(staticQris, amount) {
  const raw = String(staticQris || '').trim();
  const numAmount = Math.round(Number(amount) || 0);
  if (!raw || numAmount <= 0) {
    throw new Error('Static QRIS payload dan nominal positif wajib tersedia.');
  }

  let body = raw.replace(/6304[0-9A-Fa-f]{4}$/, '');
  body = body.replace('010211', '010212');

  const countryIdx = body.indexOf('5802ID');
  if (countryIdx === -1) {
    throw new Error('Format QRIS statis tidak valid: penanda negara 5802ID tidak ditemukan.');
  }

  let beforeCountry = body.slice(0, countryIdx);
  const fromCountry = body.slice(countryIdx);

  // Strip any existing Tag 54 before injecting exact expected_amount
  beforeCountry = beforeCountry.replace(/54(\d{2})([0-9.]+)/g, function (full, lenStr, val) {
    const len = parseInt(lenStr, 10);
    return val.length >= len ? val.slice(len) : full;
  });

  const amtStr = String(numAmount);
  const tag54 = '54' + String(amtStr.length).padStart(2, '0') + amtStr;
  const payloadWithCrcTag = beforeCountry + tag54 + fromCountry + '6304';
  return payloadWithCrcTag + computeCrc16Ccitt(payloadWithCrcTag);
}

/**
 * Validates buyer checkout input, PO window, shipping zone, and computes server-side line totals.
 */
function validateCheckoutPayload(payload, campaign, zonesById, variantsById, now) {
  const input = payload || {};
  const current = now instanceof Date ? now : new Date();

  if (!campaign || String(campaign.status || '').toUpperCase().trim() !== 'ACTIVE') {
    return { ok: false, error: 'PO_CLOSED: Kampanye pre-order sedang tidak aktif.' };
  }
  const startMs = new Date(campaign.start_at).getTime();
  const endMs = new Date(campaign.end_at).getTime();
  if (isNaN(startMs) || isNaN(endMs) || current.getTime() < startMs || current.getTime() > endMs) {
    return { ok: false, error: 'PO_CLOSED: Pemesanan hanya dibuka selama periode PO berlangsung.' };
  }

  if (input.consent_pdp !== true && String(input.consent_pdp).toLowerCase() !== 'true') {
    return { ok: false, error: 'Persetujuan pemrosesan data pribadi (UU PDP No. 27/2022) wajib disetujui.' };
  }

  const cust = input.customer || {};
  const fullName = sanitizeSpreadsheetFormula(cust.full_name || '');
  if (!fullName || fullName.length < 2 || fullName.length > 120) {
    return { ok: false, error: 'Nama lengkap pembeli wajib diisi (minimal 2 karakter).' };
  }

  const rawWa = String(cust.whatsapp || '').trim();
  if (!isValidIndonesianWhatsApp(rawWa)) {
    return { ok: false, error: 'Nomor WhatsApp tidak valid. Gunakan format Indonesia (contoh: 0812... atau 62812...).' };
  }
  const cleanWa = sanitizeSpreadsheetFormula(rawWa.replace(/[\s\-().+]/g, ''));

  const email = String(cust.email || '').trim().toLowerCase();
  if (!isValidEmail(email)) {
    return { ok: false, error: 'Format alamat email pembeli tidak valid.' };
  }

  const zoneId = String(input.zone_id || '').trim();
  const zone = zonesById && zonesById[zoneId];
  const isZoneActive = zone && (zone.is_active === true || String(zone.is_active).toUpperCase() === 'TRUE');
  if (!isZoneActive) {
    return { ok: false, error: 'Zona pengiriman tidak valid atau tidak aktif.' };
  }

  const isPickup = zone.pickup_flag === true || String(zone.pickup_flag).toUpperCase() === 'TRUE';
  const address = sanitizeSpreadsheetFormula(cust.address || '');
  if (!isPickup && address.length < 10) {
    return { ok: false, error: 'Alamat pengiriman lengkap wajib diisi (minimal 10 karakter) untuk pengiriman ekspedisi.' };
  }

  const rawItems = Array.isArray(input.items) ? input.items : [];
  if (rawItems.length === 0) {
    return { ok: false, error: 'Keranjang belanja tidak boleh kosong.' };
  }

  // Merge duplicate variant_id entries in the same submission before quota checks
  const qtyByVariant = {};
  for (let i = 0; i < rawItems.length; i++) {
    const it = rawItems[i] || {};
    const vid = String(it.variant_id || '').trim();
    const qty = Number(it.qty);
    if (!vid || !variantsById[vid]) {
      return { ok: false, error: 'Varian produk tidak ditemukan: ' + (vid || '-') };
    }
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) {
      return { ok: false, error: 'Jumlah pembelian per varian harus bilangan bulat 1 sampai 50.' };
    }
    qtyByVariant[vid] = (qtyByVariant[vid] || 0) + qty;
  }

  let subtotal = 0;
  const normalizedItems = [];
  Object.keys(qtyByVariant).forEach(function (vid) {
    const variant = variantsById[vid];
    const unitPrice = Math.round(Number(variant.price) || 0);
    const qty = qtyByVariant[vid];
    const lineTotal = unitPrice * qty;
    subtotal += lineTotal;
    normalizedItems.push({
      variant_id: vid,
      qty: qty,
      unit_price: unitPrice,
      line_total: lineTotal
    });
  });

  const shippingFee = isPickup ? 0 : Math.max(0, Math.round(Number(zone.flat_fee) || 0));

  return {
    ok: true,
    value: {
      customer: {
        full_name: fullName,
        whatsapp: cleanWa,
        email: sanitizeSpreadsheetFormula(email),
        address: isPickup ? 'Ambil di Event' : address
      },
      zone: zone,
      is_pickup: isPickup,
      items: normalizedItems,
      subtotal: subtotal,
      shipping_fee: shippingFee,
      base_amount: subtotal + shippingFee
    }
  };
}

/**
 * Verifies RFC 6376 DKIM pass in Authentication-Results and official sender domain match.
 */
function verifyDkimHeader(authResultsHeader, fromHeader, allowedDomains, allowTestSender) {
  const auth = String(authResultsHeader || '').toLowerCase();
  const from = String(fromHeader || '').toLowerCase();
  const domains = (allowedDomains || []).map(function (d) { return String(d || '').toLowerCase().trim(); }).filter(Boolean);

  const dkimPassMatch = auth.match(/dkim=pass(?:\s+[^;]*?header\.(?:d|i)=@?([a-z0-9.-]+))?/i);
  const dkimPassed = Boolean(dkimPassMatch);
  const signedDomain = dkimPassMatch && dkimPassMatch[1] ? dkimPassMatch[1].toLowerCase() : '';

  const fromDomainMatch = from.match(/@([a-z0-9.-]+)/);
  const fromDomain = fromDomainMatch ? fromDomainMatch[1].toLowerCase() : '';

  const matchesAllowedDomain = function (dom) {
    if (!dom || domains.length === 0) return false;
    return domains.some(function (allowed) {
      return dom === allowed || dom.endsWith('.' + allowed);
    });
  };

  if (dkimPassed && matchesAllowedDomain(signedDomain || fromDomain)) {
    return { valid: true, dkim_pass: true, is_test: false, domain: signedDomain || fromDomain, reason: 'dkim_pass_official' };
  }

  if (allowTestSender === true) {
    return { valid: true, dkim_pass: dkimPassed, is_test: true, domain: signedDomain || fromDomain, reason: 'allowed_test_sender' };
  }

  return {
    valid: false,
    dkim_pass: dkimPassed,
    is_test: false,
    domain: signedDomain || fromDomain,
    reason: dkimPassed ? 'untrusted_sender_domain' : 'dkim_failed_or_missing'
  };
}

/**
 * Extracts credit amount, sender name, and transaction timestamp from bank/ShopeePay notification emails.
 * Returns null for outgoing debit notifications (e.g. Top Up / Transfer Keluar).
 */
function parseBankEmail(subject, rawBody) {
  const subj = String(subject || '').trim();
  const plain = String(rawBody || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const combined = subj + ' ' + plain;

  if (/(top\s*up\s*e-?wallet|transfer keluar|pembayaran ke|debit|tarik tunai|berhasil dikirim)/i.test(combined)) {
    return null;
  }

  const jumlahMatch = plain.match(/(?:Jumlah|Nominal|Total(?:\s+Dana)?(?:\s+Masuk)?)\s*:?\s*(?:Rp\.?|IDR)\s*([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]+)(?:[.,]00)?\b/i);
  const amtMatch = jumlahMatch || combined.match(/(?:Rp\.?|IDR)\s*([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]+)(?:[.,]00)?\b/i);
  if (!amtMatch) return null;

  const amount = parseInt(amtMatch[1].replace(/[.,]/g, ''), 10) || 0;
  if (amount <= 0) return null;

  let senderName = '';
  const senderMatch = plain.match(/(?:Transfer\s+Dari|Pengirim|Dari|From)\s*:?\s*([A-Za-z][A-Za-z0-9 .,'-]{1,60}?)(?:\s*(?:-|Rekening|Jumlah|Nominal|sebesar|pada|ke|via|\.|,|$))/i);
  if (senderMatch && senderMatch[1]) {
    senderName = senderMatch[1].trim().replace(/\s+/g, ' ').slice(0, 60);
  }

  let txnTime = '';
  const timeMatch = plain.match(/(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)/);
  if (timeMatch) {
    txnTime = timeMatch[1];
  }

  return {
    amount: amount,
    sender_name: senderName,
    txn_time: txnTime
  };
}

var QRIS_ISSUER_NNS_MAP = {
  '93600002': 'BRI',
  '93600008': 'Mandiri',
  '93600009': 'BNI',
  '93600011': 'Danamon',
  '93600013': 'Permata',
  '93600014': 'BCA',
  '93600022': 'CIMB Niaga',
  '93600451': 'BSI',
  '93600535': 'SeaBank',
  '93600911': 'LinkAja',
  '93600912': 'OVO',
  '93600914': 'GoPay',
  '93600915': 'DANA',
  '93600918': 'ShopeePay'
};

function resolveQrisIssuerName(nnsCode) {
  const code = String(nnsCode || '').trim();
  if (!code) return 'QRIS';
  const label = QRIS_ISSUER_NNS_MAP[code];
  return label ? ('QRIS ' + label + ' (' + code + ')') : ('QRIS NNS ' + code);
}

function parseCsvLine_(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/**
 * Parses ShopeePay Merchant Settlement Report CSV attachments.
 * Extracts only incoming QRIS 'Payment' rows and skips 'Withdrawal' / non-payment rows.
 * Returns null if rawText is not a ShopeePay settlement CSV.
 */
function parseShopeePaySettlementCsv(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!text) return null;

  const lines = text.split(/\r?\n/).filter(function (l) { return l.trim() !== ''; });
  if (lines.length < 2) return null;

  const headers = parseCsvLine_(lines[0]).map(function (h) { return h.trim().toLowerCase(); });
  const typeIdx = headers.indexOf('transaction type');
  const amtIdx = headers.indexOf('transaction amount');
  const timeIdx = headers.indexOf('create time');
  if (typeIdx === -1 || amtIdx === -1 || timeIdx === -1) return null;

  const idIdx = headers.indexOf('transaction id');
  const issuerIdx = headers.indexOf('issuer identifier');
  const methodIdx = headers.indexOf('payment method');

  const payments = [];
  let skippedNonPayment = 0;

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine_(lines[i]);
    const txType = String(cols[typeIdx] || '').trim().toLowerCase();
    if (txType !== 'payment') {
      skippedNonPayment++;
      continue;
    }

    const amount = Math.round(Number(String(cols[amtIdx] || '').replace(/,/g, '').trim()) || 0);
    if (amount <= 0) continue;

    const rawTime = String(cols[timeIdx] || '').trim();
    // ShopeePay Settlement Create Time is WIB (UTC+7); attach +07:00 when no offset is present.
    const isoTime = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(rawTime)
      ? rawTime.replace(' ', 'T') + '+07:00'
      : rawTime;
    const txnId = idIdx !== -1 ? String(cols[idIdx] || '').trim() : '';
    const issuerId = issuerIdx !== -1 ? String(cols[issuerIdx] || '').trim() : '';
    const method = methodIdx !== -1 ? String(cols[methodIdx] || '').trim() : 'QRIS';
    const issuerLabel = resolveQrisIssuerName(issuerId);

    payments.push({
      txn_id: txnId,
      amount: amount,
      txn_time: isoTime,
      issuer_id: issuerId,
      payment_method: method || 'QRIS',
      sender_name: issuerLabel + (txnId ? ' [TXN:' + txnId + ']' : '')
    });
  }

  return {
    is_settlement_csv: true,
    payments: payments,
    skipped_non_payment: skippedNonPayment
  };
}

/**
 * Evaluates a parsed email mutation against ORDERS using the 6-branch reconciliation rules.
 */
function matchBankMutation(mutation, orders, now) {
  const mut = mutation || {};
  if (mut.dkim_valid === false) {
    return {
      match_status: 'REJECTED_SPOOF',
      order_id: '',
      note: mut.reject_reason || 'Email gagal verifikasi DKIM atau berasal dari domain pengirim asing.'
    };
  }

  const mutAmount = Math.round(Number(mut.amount) || 0);
  if (mutAmount <= 0) {
    return { match_status: 'UNMATCHED', order_id: '', note: 'Nominal mutasi tidak valid atau nol.' };
  }

  const evalTimeMs = mut.txn_time
    ? new Date(mut.txn_time).getTime()
    : (now instanceof Date ? now.getTime() : Date.now());
  const safeEvalMs = isNaN(evalTimeMs) ? Date.now() : evalTimeMs;

  const matchingOrders = (orders || []).filter(function (o) {
    return Math.round(Number(o.expected_amount) || 0) === mutAmount;
  });

  if (matchingOrders.length === 0) {
    return { match_status: 'UNMATCHED', order_id: '', note: 'Tidak ada pesanan dengan expected_amount ' + mutAmount };
  }

  const pendingMatches = matchingOrders.filter(function (o) {
    return String(o.status || '').toUpperCase().trim() === 'PENDING_PAYMENT';
  });

  if (pendingMatches.length === 1) {
    const target = pendingMatches[0];
    const expMs = new Date(target.expires_at).getTime();
    if (!isNaN(expMs) && safeEvalMs > expMs) {
      return {
        match_status: 'LATE_PAYMENT',
        order_id: target.order_id,
        note: 'Pembayaran melewati batas waktu expires_at (' + target.expires_at + ').'
      };
    }
    return {
      match_status: 'MATCHED',
      order_id: target.order_id,
      note: 'Cocok otomatis berdasarkan nominal unik ' + mutAmount
    };
  }

  if (pendingMatches.length > 1) {
    return {
      match_status: 'UNMATCHED',
      order_id: '',
      note: 'Ambigu: ' + pendingMatches.length + ' pesanan PENDING_PAYMENT memiliki nominal yang sama.'
    };
  }

  const paidMatches = matchingOrders.filter(function (o) {
    const st = String(o.status || '').toUpperCase().trim();
    return ['PAID', 'IN_PRODUCTION', 'READY', 'SHIPPED', 'PICKED_UP', 'COMPLETED'].indexOf(st) !== -1;
  });
  if (paidMatches.length > 0) {
    return {
      match_status: 'DUPLICATE_PAYMENT',
      order_id: paidMatches[0].order_id,
      note: 'Mutasi ganda terdeteksi untuk pesanan yang sudah berstatus ' + paidMatches[0].status
    };
  }

  const expiredMatches = matchingOrders.filter(function (o) {
    return String(o.status || '').toUpperCase().trim() === 'EXPIRED';
  });
  if (expiredMatches.length > 0) {
    // H+1 settlement CSV arrives after 60-min expiry; auto-match if Create Time proves buyer paid on time.
    const onTimeExpired = expiredMatches.filter(function (o) {
      const expMs = new Date(o.expires_at).getTime();
      const createdMs = o.created_at ? new Date(o.created_at).getTime() : NaN;
      const afterStart = isNaN(createdMs) || safeEvalMs >= createdMs - 60000;
      return !isNaN(expMs) && afterStart && safeEvalMs <= expMs;
    });
    if (onTimeExpired.length === 1) {
      return {
        match_status: 'MATCHED',
        order_id: onTimeExpired[0].order_id,
        recovered_from_expired: true,
        note: 'Cocok H+1 Settlement: waktu transaksi (' + (mut.txn_time || '') + ') valid di dalam batas waktu pembayaran.'
      };
    }
    if (onTimeExpired.length > 1) {
      return {
        match_status: 'UNMATCHED',
        order_id: '',
        note: 'Ambigu H+1: ' + onTimeExpired.length + ' pesanan EXPIRED memiliki nominal & jendela waktu yang sama.'
      };
    }
    return {
      match_status: 'LATE_PAYMENT',
      order_id: expiredMatches[0].order_id,
      note: 'Dana masuk untuk pesanan yang sudah berstatus EXPIRED.'
    };
  }

  return {
    match_status: 'UNMATCHED',
    order_id: '',
    note: 'Pesanan terkait berstatus terminal (' + matchingOrders[0].status + ').'
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ORDER_STATUS_LIST,
    STATUS_HOLDS_QUOTA,
    ORDER_TRANSITIONS,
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
    matchBankMutation
  };
}
