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
  const allowedDomains = getSecureProp_('ALLOWED_EMAIL_DOMAINS', 'wallet.airpay.co.id,shopeepay.co.id,seabank.co.id')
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
