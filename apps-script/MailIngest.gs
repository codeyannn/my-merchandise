/**
 * MailIngest.gs
 * Narrow GmailApp ingestion with Message-ID deduplication, RFC 6376 DKIM header verification,
 * and append-only raw layer persistence to BANK_EMAILS.
 */

function syncBankEmails(actorLabel) {
  if (typeof GmailApp === 'undefined') {
    return { status: 'error', message: 'GmailApp hanya tersedia di runtime Google Apps Script.' };
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const emailSheet = ss.getSheetByName(SHEET_NAMES.BANK_EMAILS);
  if (!emailSheet) {
    throw new Error("Required sheet 'BANK_EMAILS' is missing.");
  }

  const query = getSecureProp_(
    'BANK_EMAIL_QUERY',
    '(label:po-bank OR from:wallet.airpay.co.id OR from:shopeepay.co.id OR from:seabank.co.id) newer_than:7d'
  );
  const allowedDomains = getSecureProp_('ALLOWED_EMAIL_DOMAINS', 'airpay.co.id,shopeepay.co.id,seabank.co.id')
    .split(',')
    .map(function (d) { return d.trim().toLowerCase(); })
    .filter(Boolean);
  const allowTestSender = getSecureProp_('ALLOW_TEST_SENDER', 'false').toLowerCase() === 'true';

  const existingRecords = readRecords_(emailSheet);
  const seenMessageIds = new Set();
  existingRecords.forEach(function (r) {
    const mid = String(r.message_id || '').trim();
    if (mid) seenMessageIds.add(mid);
  });

  const threads = GmailApp.search(query, 0, 30);
  const rowsToAppend = [];
  let duplicatesSkipped = 0;

  for (let i = 0; i < threads.length; i++) {
    const messages = threads[i].getMessages();
    for (let j = 0; j < messages.length; j++) {
      const msg = messages[j];
      const messageId = String(
        (typeof msg.getHeader === 'function' ? msg.getHeader('Message-ID') : '') || msg.getId()
      ).trim();

      if (seenMessageIds.has(messageId)) {
        duplicatesSkipped++;
        continue;
      }
      seenMessageIds.add(messageId);

      const fromHeader = String(
        (typeof msg.getHeader === 'function' ? msg.getHeader('From') : '') || msg.getFrom() || ''
      ).trim();
      const authResults = String(
        typeof msg.getHeader === 'function' ? msg.getHeader('Authentication-Results') : ''
      ).trim();
      const subject = String(msg.getSubject() || '').trim();
      let rawBody = String(msg.getPlainBody() || msg.getBody() || '').trim();
      // ShopeePay Settlement Report sends an empty body with transactions in a CSV attachment.
      if (typeof msg.getAttachments === 'function') {
        const attachments = msg.getAttachments() || [];
        for (let a = 0; a < attachments.length; a++) {
          const att = attachments[a];
          const attName = String((typeof att.getName === 'function' ? att.getName() : '') || '').toLowerCase();
          if (attName.endsWith('.csv')) {
            const csvContent = String(att.getDataAsString('UTF-8') || '').trim();
            if (csvContent) {
              rawBody = csvContent;
              break;
            }
          }
        }
      }
      rawBody = rawBody.slice(0, 45000);
      const receivedAt = msg.getDate() ? msg.getDate().toISOString() : new Date().toISOString();

      const dkimRes = verifyDkimHeader(authResults, fromHeader, allowedDomains, allowTestSender);
      const emailRowId = 'EML-' + Utilities.getUuid().substring(0, 8).toUpperCase();

      rowsToAppend.push([
        emailRowId,
        messageId,
        receivedAt,
        sanitizeSpreadsheetFormula(fromHeader),
        sanitizeSpreadsheetFormula(subject),
        rawBody,
        authResults,
        dkimRes.dkim_pass,
        dkimRes.is_test,
        false
      ]);
    }
  }

  if (rowsToAppend.length > 0) {
    appendRowsBatch_(emailSheet, rowsToAppend);
    SpreadsheetApp.flush();
  }

  const reconcileRes = reconcileUnprocessedEmails_(actorLabel || 'SYSTEM_MAIL');

  return {
    status: 'ok',
    threads_scanned: threads.length,
    emails_ingested: rowsToAppend.length,
    duplicates_skipped: duplicatesSkipped,
    reconcile: reconcileRes
  };
}

function escapeEmailHtml_(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatWibNow_() {
  const now = new Date();
  if (typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function') {
    return Utilities.formatDate(now, 'Asia/Jakarta', 'yyyy-MM-dd HH:mm:ss') + ' WIB';
  }
  return now.toISOString();
}

/**
 * Sends an alert email to ADMIN_EMAILS when a buyer clicks "Sudah Bayar" on the QRIS page.
 */
function sendAdminPaymentClaimEmail_(ss, order, customer) {
  if (typeof MailApp === 'undefined' || typeof MailApp.sendEmail !== 'function') {
    return { sent: false, error: 'MailApp tidak tersedia.' };
  }
  const admins = getSecureProp_('ADMIN_EMAILS', '')
    .split(',')
    .map(function (e) { return e.trim(); })
    .filter(Boolean);
  if (admins.length === 0) {
    return { sent: false, error: 'ADMIN_EMAILS belum dikonfigurasi di ScriptProperties.' };
  }

  const baseUrl = getSecureProp_('FRONTEND_URL', 'https://my-merchandise.netlify.app').replace(/\/+$/, '');
  const adminUrl = baseUrl + '/admin.html';
  const amountText = formatRupiah(order.expected_amount);
  const buyerName = String((customer && customer.full_name) || 'Pembeli').replace(/^'/, '');
  const buyerWa = String((customer && customer.whatsapp) || '-').replace(/^'/, '');
  const claimedAt = formatWibNow_();

  const htmlBody =
    '<div style="font-family:sans-serif;max-width:560px;color:#1A3152;">' +
    '<h3 style="margin-bottom:6px;">[CEK QRIS PO] Pembeli Mengklik Sudah Bayar</h3>' +
    '<p style="margin-top:0;">Periksa riwayat transaksi di aplikasi ShopeePay Merchant, lalu konfirmasi pesanan jika nominal persis sudah masuk:</p>' +
    '<div style="background:#F8FAFC;border:1px solid #CBD5E1;border-radius:8px;padding:12px;margin:12px 0;">' +
    '<div><strong>Order ID:</strong> <code>' + escapeEmailHtml_(order.order_id) + '</code></div>' +
    '<div><strong>Nominal Persis:</strong> <strong style="color:#047857;">' + escapeEmailHtml_(amountText) + '</strong></div>' +
    '<div><strong>Pembeli:</strong> ' + escapeEmailHtml_(buyerName) + ' (' + escapeEmailHtml_(buyerWa) + ')</div>' +
    '<div><strong>Waktu Klaim:</strong> ' + escapeEmailHtml_(claimedAt) + '</div>' +
    '</div>' +
    '<p><a href="' + escapeEmailHtml_(adminUrl) + '" style="display:inline-block;background:#1A3152;color:#FFFFFF;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:bold;">Buka Portal Admin</a></p>' +
    '</div>';

  try {
    MailApp.sendEmail({
      to: admins.join(','),
      subject: '[CEK QRIS PO] ' + amountText + ' - ' + order.order_id + ' (' + buyerName + ')',
      htmlBody: htmlBody
    });
    return { sent: true, error: '' };
  } catch (err) {
    Logger.log('sendAdminPaymentClaimEmail_ error: ' + err.message);
    return { sent: false, error: err.message };
  }
}

var STATUS_EMAIL_LABELS_ = {
  PAID: 'Pembayaran Terkonfirmasi (Lunas)',
  IN_PRODUCTION: 'Pesanan Sedang Diproduksi',
  READY: 'Pesanan Siap Kirim / Diambil di Event',
  SHIPPED: 'Pesanan Dalam Pengiriman',
  PICKED_UP: 'Pesanan Sudah Diambil di Event',
  COMPLETED: 'Pesanan Selesai',
  REFUNDED: 'Dana Dikembalikan (Refund)'
};

/**
 * Notifies the buyer via email whenever their order status changes (never throws on mail failure).
 */
function sendOrderStatusUpdateEmail_(ss, orderId, oldStatus, newStatus, extra) {
  if (typeof MailApp === 'undefined' || typeof MailApp.sendEmail !== 'function') {
    return { sent: false, error: 'MailApp tidak tersedia.' };
  }
  try {
    const orders = readRecords_(ss.getSheetByName(SHEET_NAMES.ORDERS));
    const order = orders.find(function (o) { return o.order_id === orderId; });
    if (!order) return { sent: false, error: 'Order tidak ditemukan.' };

    const customers = readRecords_(ss.getSheetByName(SHEET_NAMES.CUSTOMERS));
    const cust = customers.find(function (c) { return c.customer_id === order.customer_id; });
    const toEmail = cust && cust.email ? String(cust.email).replace(/^'/, '').trim() : '';
    if (!toEmail || !isValidEmail(toEmail)) {
      return { sent: false, error: 'Email pembeli tidak valid.' };
    }

    const info = extra || {};
    const statusLabel = STATUS_EMAIL_LABELS_[newStatus] || newStatus;
    const baseUrl = getSecureProp_('FRONTEND_URL', 'https://my-merchandise.netlify.app').replace(/\/+$/, '');
    const trackUrl = baseUrl + '/order.html';

    let extraHtml = '';
    if (info.courier || info.tracking_no) {
      extraHtml += '<div><strong>Kurir / Resi:</strong> ' + escapeEmailHtml_(info.courier || '-') + ' / <code>' + escapeEmailHtml_(info.tracking_no || '-') + '</code></div>';
    }
    if (info.reason) {
      extraHtml += '<div><strong>Catatan Admin:</strong> ' + escapeEmailHtml_(info.reason) + '</div>';
    }

    const htmlBody =
      '<div style="font-family:sans-serif;max-width:560px;color:#1A3152;">' +
      '<h3 style="margin-bottom:6px;">Update Status Pesanan: ' + escapeEmailHtml_(order.order_id) + '</h3>' +
      '<p>Halo <strong>' + escapeEmailHtml_((cust && cust.full_name) || 'Pembeli') + '</strong>,</p>' +
      '<p>Status pesanan Pre-Order Merchandise Anda baru saja diperbarui:</p>' +
      '<div style="background:#F8FAFC;border:1px solid #CBD5E1;border-radius:8px;padding:12px;margin:12px 0;">' +
      '<div><strong>Status Terbaru:</strong> <strong style="color:#047857;">' + escapeEmailHtml_(statusLabel) + '</strong> (' + escapeEmailHtml_(newStatus) + ')</div>' +
      '<div><strong>Total Tagihan:</strong> ' + escapeEmailHtml_(formatRupiah(order.expected_amount)) + '</div>' +
      extraHtml +
      '</div>' +
      '<p>Anda dapat memantau detail pesanan kapan saja melalui halaman <a href="' + escapeEmailHtml_(trackUrl) + '">Lacak Pesanan</a> dengan ID Pesanan &amp; Token Pribadi Anda.</p>' +
      '</div>';

    MailApp.sendEmail({
      to: toEmail,
      subject: '[MERCH PO] ' + order.order_id + ' - ' + statusLabel,
      htmlBody: htmlBody
    });
    return { sent: true, error: '' };
  } catch (err) {
    Logger.log('sendOrderStatusUpdateEmail_ error (' + orderId + '): ' + err.message);
    return { sent: false, error: err.message };
  }
}

/**
 * Run once manually from the Apps Script editor to trigger the MailApp OAuth consent dialog.
 */
function authorizeMailApp() {
  Logger.log('MailApp authorized. Remaining daily quota: ' + MailApp.getRemainingDailyQuota());
}
