/**
 * AuditLog.gs
 * Append-only audit log writer with secret redaction and paginated admin reader.
 */

function redactAuditText_(raw) {
  let text = String(raw === undefined || raw === null ? '' : raw);
  text = text.replace(/\b[0-9a-f]{64}\b/gi, '[REDACTED_TOKEN]');
  text = text.replace(/eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+/g, '[REDACTED_JWT]');
  return text.slice(0, 500);
}

function appendAuditLog_(ss, actor, action, entity, entityId, oldVal, newVal, reason) {
  const targetSs = ss || SpreadsheetApp.getActiveSpreadsheet();
  const sheet = targetSs.getSheetByName(SHEET_NAMES.AUDIT_LOG);
  if (!sheet) return;

  const auditId = 'AUD_' + Utilities.getUuid().substring(0, 8).toUpperCase();
  const row = [
    auditId,
    String(actor || 'SYSTEM').slice(0, 120),
    String(action || '').slice(0, 80),
    String(entity || '').slice(0, 60),
    String(entityId || '').slice(0, 60),
    redactAuditText_(oldVal),
    redactAuditText_(newVal),
    sanitizeSpreadsheetFormula(redactAuditText_(reason)),
    new Date().toISOString()
  ];
  appendRowsBatch_(sheet, [row]);
}

function getAuditLogsAdmin(idToken, limit, offset) {
  requireAdmin_(idToken);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAMES.AUDIT_LOG);
  if (!sheet || sheet.getLastRow() <= 1) {
    return { status: 'ok', items: [], total: 0, limit: 25, offset: 0 };
  }

  const all = readRecords_(sheet).reverse();
  const lim = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));
  const off = Math.max(0, parseInt(offset, 10) || 0);
  const slice = all.slice(off, off + lim).map(function (r) {
    return {
      audit_id: r.audit_id,
      actor: r.actor,
      action: r.action,
      entity: r.entity,
      entity_id: r.entity_id,
      old_value: r.old_value,
      new_value: r.new_value,
      reason: r.reason,
      created_at: r.created_at
    };
  });

  return { status: 'ok', items: slice, total: all.length, limit: lim, offset: off };
}
