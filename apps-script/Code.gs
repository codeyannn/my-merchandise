/**
 * Code.gs
 * Single HTTP router for PreOrderMerchApp.
 * GET serves strictly public catalog data; all sensitive/admin actions run via POST text/plain JSON body.
 */

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    if (params.token || params.id_token || params.access_token) {
      return jsonResponse_({
        status: 'error',
        message: 'Forbidden: Token autentikasi tidak boleh dikirim melalui URL query string.'
      });
    }

    const action = String(params.action || 'get_catalog_bundle').trim();
    if (action === 'get_catalog_bundle') {
      return jsonResponse_(getCatalogBundle());
    }

    return jsonResponse_({
      status: 'error',
      message: 'Unsupported GET action. Gunakan POST untuk aksi pesanan dan admin.'
    });
  } catch (err) {
    return jsonResponse_({ status: 'error', message: err.message });
  }
}

function doPost(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    if (params.token || params.id_token || params.access_token) {
      return jsonResponse_({
        status: 'error',
        message: 'Forbidden: Token tidak boleh dikirim melalui URL query string.'
      });
    }

    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ status: 'error', message: 'Missing POST JSON payload.' });
    }

    let body = {};
    try {
      body = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse_({ status: 'error', message: 'Invalid JSON payload.' });
    }

    const action = String(body.action || params.action || '').trim();
    const idToken = typeof body.id_token === 'string' ? body.id_token : '';

    if (action === 'get_catalog_bundle') {
      return jsonResponse_(getCatalogBundle());
    }
    if (action === 'create_order') {
      return jsonResponse_(createOrder(body));
    }
    if (action === 'get_order_status') {
      return jsonResponse_(getOrderStatus(body.order_id, body.token));
    }
    if (action === 'cancel_order') {
      return jsonResponse_(cancelOrderByBuyer(body.order_id, body.token));
    }
    if (action === 'notify_order_paid') {
      return jsonResponse_(notifyOrderPaymentClaimed(body.order_id, body.token));
    }
    if (action === 'admin_dashboard_summary') {
      return jsonResponse_(getAdminDashboardSummary(idToken));
    }
    if (action === 'admin_save_campaign') {
      return jsonResponse_(saveCampaignAdmin(idToken, body));
    }
    if (action === 'admin_save_product_variant') {
      return jsonResponse_(saveProductVariantAdmin(idToken, body));
    }
    if (action === 'admin_list_orders') {
      return jsonResponse_(listOrdersAdmin(idToken, body.filters));
    }
    if (action === 'admin_sync_emails') {
      const admin = requireAdmin_(idToken);
      return jsonResponse_(syncBankEmails(admin.email));
    }
    if (action === 'admin_list_mutations') {
      return jsonResponse_(listMutationsAdmin(idToken, body.status_filter));
    }
    if (action === 'admin_manual_match') {
      return jsonResponse_(manualMatchMutationAdmin(idToken, body.mutation_id, body.order_id, body.reason));
    }
    if (action === 'admin_update_fulfillment') {
      return jsonResponse_(updateOrderFulfillmentAdmin(idToken, body));
    }
    if (action === 'admin_get_reports') {
      return jsonResponse_(getAdminReports(idToken, body.report_type));
    }
    if (action === 'admin_run_etl') {
      return jsonResponse_(runWarehouseEtlAdmin(idToken));
    }
    if (action === 'admin_bi_dashboard') {
      return jsonResponse_(getAdminBiDashboard(idToken));
    }
    if (action === 'admin_audit_logs') {
      return jsonResponse_(getAuditLogsAdmin(idToken, body.limit, body.offset));
    }

    return jsonResponse_({ status: 'error', message: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse_({ status: 'error', message: err.message });
  }
}
