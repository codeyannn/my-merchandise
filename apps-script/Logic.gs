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

var PAID_ORDER_STATUSES = {
  PAID: true,
  IN_PRODUCTION: true,
  READY: true,
  SHIPPED: true,
  PICKED_UP: true,
  COMPLETED: true
};

var ID_DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

/**
 * Converts an ISO timestamp to a WIB (UTC+7) DIM_DATE record.
 */
function toWibDateDim_(isoString) {
  const ms = new Date(isoString || '').getTime();
  const baseMs = isNaN(ms) ? Date.now() : ms;
  const wib = new Date(baseMs + 7 * 60 * 60 * 1000);
  const yyyy = wib.getUTCFullYear();
  const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(wib.getUTCDate()).padStart(2, '0');
  const dow = wib.getUTCDay();

  // ISO-like week number in WIB calendar
  const jan1 = Date.UTC(yyyy, 0, 1);
  const dayOfYear = Math.floor((Date.UTC(yyyy, wib.getUTCMonth(), wib.getUTCDate()) - jan1) / 86400000) + 1;
  const weekOfYear = Math.ceil((dayOfYear + new Date(jan1).getUTCDay()) / 7);

  return {
    date_key: Number(String(yyyy) + mm + dd),
    full_date: yyyy + '-' + mm + '-' + dd,
    day_name: ID_DAY_NAMES[dow],
    week_of_year: weekOfYear,
    month: yyyy + '-' + mm,
    is_weekend: dow === 0 || dow === 6
  };
}

/**
 * Transforms 3NF OLTP tables into a Kimball Star Schema Data Mart (1 Fact + 4 Dimensions).
 */
function buildStarSchemaDataMart(oltp) {
  const src = oltp || {};
  const orders = src.orders || [];
  const orderItems = src.orderItems || [];
  const variants = src.variants || [];
  const products = src.products || [];
  const zones = src.zones || [];
  const mutations = src.mutations || [];

  const prodById = {};
  products.forEach(function (p) { prodById[p.product_id] = p; });

  const dimVariant = variants.map(function (v) {
    const p = prodById[v.product_id] || {};
    return {
      variant_key: String(v.variant_id || ''),
      product_id: String(v.product_id || ''),
      product_name: String(p.name || v.product_id || ''),
      sku: String(v.sku || ''),
      size: String(v.size || ''),
      color: String(v.color || ''),
      unit_price: Math.round(Number(v.price) || 0),
      quota: Math.round(Number(v.quota) || 0)
    };
  });

  const dimZone = zones.map(function (z) {
    const isPickup = z.pickup_flag === true || String(z.pickup_flag).toUpperCase() === 'TRUE';
    return {
      zone_key: String(z.zone_id || ''),
      zone_name: String(z.zone_name || ''),
      fulfillment_type: isPickup ? 'PICKUP' : 'DELIVERY',
      flat_fee: Math.round(Number(z.flat_fee) || 0)
    };
  });

  const matchedMutByOrder = {};
  mutations.forEach(function (m) {
    if (String(m.match_status || '').toUpperCase().trim() === 'MATCHED' && m.order_id) {
      if (!matchedMutByOrder[m.order_id]) matchedMutByOrder[m.order_id] = m;
    }
  });

  const orderById = {};
  let oltpPaidRevenue = 0;
  orders.forEach(function (o) {
    orderById[o.order_id] = o;
    const st = String(o.status || '').toUpperCase().trim();
    if (PAID_ORDER_STATUSES[st]) {
      oltpPaidRevenue += Math.round(Number(o.expected_amount) || 0);
    }
  });

  const dimDateMap = {};
  const dimChannelMap = {};
  const allocatedOrderIds = {};
  const factRows = [];
  let olapPaidRevenue = 0;

  orderItems.forEach(function (it, idx) {
    const ord = orderById[it.order_id];
    if (!ord) return;

    const st = String(ord.status || '').toUpperCase().trim();
    const isPaid = Boolean(PAID_ORDER_STATUSES[st]);
    const dateDim = toWibDateDim_(ord.created_at);
    dimDateMap[dateDim.date_key] = dateDim;

    let chKey = 'CH-UNPAID';
    let issuerNns = '-';
    let issuerName = 'Belum Dibayar';
    let verMode = 'NONE';

    const mut = matchedMutByOrder[ord.order_id];
    if (mut) {
      const sender = String(mut.sender_name || '');
      const nnsMatch = sender.match(/\((\d{8})\)/);
      issuerNns = nnsMatch ? nnsMatch[1] : 'UNKNOWN';
      issuerName = nnsMatch ? resolveQrisIssuerName(issuerNns) : (sender.split('[')[0].trim() || 'QRIS / Bank');
      verMode = String(mut.matched_by || '').toUpperCase() === 'SYSTEM_MAIL' ? 'AUTO_DKIM_CSV' : 'MANUAL_MATCH';
      chKey = 'CH-' + issuerNns + '-' + verMode;
    } else if (isPaid) {
      chKey = 'CH-MANUAL-ADMIN';
      issuerNns = '-';
      issuerName = 'Konfirmasi Manual Admin';
      verMode = 'MANUAL_ADMIN';
    }
    dimChannelMap[chKey] = {
      channel_key: chKey,
      issuer_nns: issuerNns,
      issuer_name: issuerName,
      verification_mode: verMode
    };

    // Allocate order-level shipping_fee and unique_code to the first item so SUM() reconciles 100% with ORDERS.
    const isFirstItem = !allocatedOrderIds[ord.order_id];
    allocatedOrderIds[ord.order_id] = true;
    const shipAlloc = isFirstItem ? Math.round(Number(ord.shipping_fee) || 0) : 0;
    const codeAlloc = isFirstItem ? Math.round(Number(ord.unique_code) || 0) : 0;

    const qty = Math.round(Number(it.qty) || 0);
    const unitPrice = Math.round(Number(it.unit_price) || 0);
    const grossRev = Math.round(Number(it.line_total) || qty * unitPrice);

    let lagMin = '';
    if (isPaid && ord.created_at && ord.paid_at) {
      const cMs = new Date(ord.created_at).getTime();
      const pMs = new Date(ord.paid_at).getTime();
      if (!isNaN(cMs) && !isNaN(pMs)) {
        lagMin = Math.max(0, Math.round((pMs - cMs) / 60000));
      }
    }

    if (isPaid) {
      olapPaidRevenue += grossRev + shipAlloc + codeAlloc;
    }

    factRows.push({
      fact_id: 'FCT-' + String(idx + 1).padStart(5, '0'),
      order_id: String(ord.order_id || ''),
      order_item_id: String(it.order_item_id || ''),
      date_key: dateDim.date_key,
      variant_key: String(it.variant_id || ''),
      zone_key: String(ord.zone_id || ''),
      channel_key: chKey,
      order_status: st,
      is_paid: isPaid,
      qty: qty,
      unit_price: unitPrice,
      gross_revenue: grossRev,
      shipping_alloc: shipAlloc,
      unique_code_alloc: codeAlloc,
      payment_lag_minutes: lagMin
    });
  });

  const dimDate = Object.keys(dimDateMap)
    .map(function (k) { return dimDateMap[k]; })
    .sort(function (a, b) { return a.date_key - b.date_key; });

  const dimChannel = Object.keys(dimChannelMap)
    .map(function (k) { return dimChannelMap[k]; })
    .sort(function (a, b) { return a.channel_key.localeCompare(b.channel_key); });

  return {
    dim_date: dimDate,
    dim_product_variant: dimVariant,
    dim_shipping_zone: dimZone,
    dim_payment_channel: dimChannel,
    fact_order_sales: factRows,
    reconciliation: {
      oltp_item_count: orderItems.length,
      fact_row_count: factRows.length,
      oltp_paid_revenue: oltpPaidRevenue,
      olap_paid_revenue: olapPaidRevenue,
      balanced: orderItems.length === factRows.length && oltpPaidRevenue === olapPaidRevenue
    }
  };
}

/**
 * Computes Business Intelligence KPIs and chart series strictly from Star Schema Data Mart tables.
 */
function computeBiMetrics(mart) {
  const m = mart || {};
  const dimDate = m.dim_date || [];
  const dimVariant = m.dim_product_variant || [];
  const dimZone = m.dim_shipping_zone || [];
  const dimChannel = m.dim_payment_channel || [];
  const facts = m.fact_order_sales || [];

  const dateByKey = {};
  dimDate.forEach(function (d) { dateByKey[String(d.date_key)] = d; });
  const zoneByKey = {};
  dimZone.forEach(function (z) { zoneByKey[String(z.zone_key)] = z; });
  const channelByKey = {};
  dimChannel.forEach(function (c) { channelByKey[String(c.channel_key)] = c; });

  const allOrders = {};
  const paidOrders = {};
  const completedOrders = {};
  const droppedOrders = {};

  let totalGrossRevenue = 0;
  let totalExpectedRevenue = 0;
  let totalQtySold = 0;
  let lagSum = 0;
  let lagCount = 0;

  const dailyMap = {};
  const variantSoldMap = {};
  const channelAgg = {};
  const zoneAgg = {};

  facts.forEach(function (f) {
    const oid = String(f.order_id || '');
    const st = String(f.order_status || '').toUpperCase().trim();
    const isPaid = f.is_paid === true || String(f.is_paid).toUpperCase() === 'TRUE';
    const qty = Math.round(Number(f.qty) || 0);
    const gross = Math.round(Number(f.gross_revenue) || 0);
    const expected = gross + Math.round(Number(f.shipping_alloc) || 0) + Math.round(Number(f.unique_code_alloc) || 0);
    const dKey = String(f.date_key || '');

    const isNewOrder = !allOrders[oid];
    allOrders[oid] = st;
    if (isPaid) paidOrders[oid] = true;
    if (st === 'COMPLETED') completedOrders[oid] = true;
    if (st === 'EXPIRED' || st === 'CANCELLED' || st === 'REFUNDED') droppedOrders[oid] = true;

    if (!dailyMap[dKey]) {
      const dd = dateByKey[dKey] || {};
      dailyMap[dKey] = {
        date_key: Number(dKey) || 0,
        full_date: dd.full_date || dKey,
        day_name: dd.day_name || '',
        _orders: {},
        _paidOrders: {},
        qty_sold: 0,
        revenue: 0
      };
    }
    dailyMap[dKey]._orders[oid] = true;

    if (isPaid) {
      totalGrossRevenue += gross;
      totalExpectedRevenue += expected;
      totalQtySold += qty;
      dailyMap[dKey]._paidOrders[oid] = true;
      dailyMap[dKey].qty_sold += qty;
      dailyMap[dKey].revenue += expected;

      if (isNewOrder && f.payment_lag_minutes !== '' && f.payment_lag_minutes !== null && f.payment_lag_minutes !== undefined) {
        const lagVal = Number(f.payment_lag_minutes);
        if (!isNaN(lagVal)) {
          lagSum += lagVal;
          lagCount++;
        }
      }

      const vk = String(f.variant_key || '');
      if (!variantSoldMap[vk]) variantSoldMap[vk] = { qty: 0, revenue: 0 };
      variantSoldMap[vk].qty += qty;
      variantSoldMap[vk].revenue += gross;

      const ck = String(f.channel_key || '');
      if (!channelAgg[ck]) {
        const ch = channelByKey[ck] || {};
        channelAgg[ck] = {
          channel_key: ck,
          issuer_name: ch.issuer_name || ck,
          verification_mode: ch.verification_mode || 'UNKNOWN',
          _orders: {},
          revenue: 0
        };
      }
      channelAgg[ck]._orders[oid] = true;
      channelAgg[ck].revenue += expected;

      const zk = String(f.zone_key || '');
      if (!zoneAgg[zk]) {
        const zn = zoneByKey[zk] || {};
        zoneAgg[zk] = {
          zone_key: zk,
          zone_name: zn.zone_name || zk,
          fulfillment_type: zn.fulfillment_type || 'DELIVERY',
          _orders: {},
          revenue: 0
        };
      }
      zoneAgg[zk]._orders[oid] = true;
      zoneAgg[zk].revenue += expected;
    }
  });

  const totalOrdersCount = Object.keys(allOrders).length;
  const paidOrdersCount = Object.keys(paidOrders).length;
  const completedOrdersCount = Object.keys(completedOrders).length;
  const droppedOrdersCount = Object.keys(droppedOrders).length;

  let totalQuota = 0;
  const variantUtilization = dimVariant.map(function (v) {
    const quota = Math.round(Number(v.quota) || 0);
    totalQuota += quota;
    const sold = variantSoldMap[v.variant_key] || { qty: 0, revenue: 0 };
    const pct = quota > 0 ? Math.round((sold.qty / quota) * 1000) / 10 : 0;
    return {
      variant_key: v.variant_key,
      sku: v.sku,
      product_name: v.product_name,
      size: v.size,
      color: v.color,
      quota: quota,
      qty_sold: sold.qty,
      revenue: sold.revenue,
      sell_through_pct: pct
    };
  }).sort(function (a, b) { return b.sell_through_pct - a.sell_through_pct || b.qty_sold - a.qty_sold; });

  const dailyTrend = Object.keys(dailyMap)
    .map(function (k) {
      const d = dailyMap[k];
      return {
        date_key: d.date_key,
        full_date: d.full_date,
        day_name: d.day_name,
        orders_count: Object.keys(d._orders).length,
        paid_orders_count: Object.keys(d._paidOrders).length,
        qty_sold: d.qty_sold,
        revenue: d.revenue
      };
    })
    .sort(function (a, b) { return a.date_key - b.date_key; });

  const channelBreakdown = Object.keys(channelAgg).map(function (k) {
    const c = channelAgg[k];
    return {
      channel_key: c.channel_key,
      issuer_name: c.issuer_name,
      verification_mode: c.verification_mode,
      orders_count: Object.keys(c._orders).length,
      revenue: c.revenue
    };
  }).sort(function (a, b) { return b.revenue - a.revenue; });

  const zoneBreakdown = Object.keys(zoneAgg).map(function (k) {
    const z = zoneAgg[k];
    return {
      zone_key: z.zone_key,
      zone_name: z.zone_name,
      fulfillment_type: z.fulfillment_type,
      orders_count: Object.keys(z._orders).length,
      revenue: z.revenue
    };
  }).sort(function (a, b) { return b.revenue - a.revenue; });

  return {
    kpis: {
      total_orders: totalOrdersCount,
      paid_orders: paidOrdersCount,
      completed_orders: completedOrdersCount,
      conversion_rate_pct: totalOrdersCount > 0 ? Math.round((paidOrdersCount / totalOrdersCount) * 1000) / 10 : 0,
      total_gross_revenue: totalGrossRevenue,
      total_expected_revenue: totalExpectedRevenue,
      formatted_expected_revenue: formatRupiah(totalExpectedRevenue),
      aov: paidOrdersCount > 0 ? Math.round(totalExpectedRevenue / paidOrdersCount) : 0,
      formatted_aov: formatRupiah(paidOrdersCount > 0 ? Math.round(totalExpectedRevenue / paidOrdersCount) : 0),
      total_qty_sold: totalQtySold,
      total_quota: totalQuota,
      sell_through_rate_pct: totalQuota > 0 ? Math.round((totalQtySold / totalQuota) * 1000) / 10 : 0,
      avg_payment_lag_minutes: lagCount > 0 ? Math.round((lagSum / lagCount) * 10) / 10 : 0
    },
    daily_trend: dailyTrend,
    variant_utilization: variantUtilization,
    channel_breakdown: channelBreakdown,
    zone_breakdown: zoneBreakdown,
    funnel: [
      { stage: 'CHECKOUT', label: 'Total Checkout', count: totalOrdersCount },
      { stage: 'PAID', label: 'Lunas (PAID+)', count: paidOrdersCount },
      { stage: 'COMPLETED', label: 'Selesai (COMPLETED)', count: completedOrdersCount },
      { stage: 'DROPPED', label: 'Batal / Kedaluwarsa', count: droppedOrdersCount }
    ]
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
    matchBankMutation,
    buildStarSchemaDataMart,
    computeBiMetrics
  };
}
