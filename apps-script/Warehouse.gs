/**
 * Warehouse.gs
 * Kimball Star Schema Data Mart ETL (3NF OLTP -> 1 Fact + 4 Dimensions)
 * and Business Intelligence analytical queries (DAMA-DMBOK Ch. 11).
 */

var WAREHOUSE_SHEET_KEYS = [
  'DIM_DATE',
  'DIM_PRODUCT_VARIANT',
  'DIM_SHIPPING_ZONE',
  'DIM_PAYMENT_CHANNEL',
  'FACT_ORDER_SALES'
];

function ensureWarehouseSheets_(ss) {
  WAREHOUSE_SHEET_KEYS.forEach(function (name) {
    let sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
    }
    if (sheet.getLastRow() === 0) {
      const headers = SCHEMA_HEADERS[name];
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
    }
  });
}

function recordsToMatrix_(headers, records) {
  return (records || []).map(function (rec) {
    return headers.map(function (h) {
      return rec[h] === undefined || rec[h] === null ? '' : rec[h];
    });
  });
}

/**
 * Full-refresh ETL pipeline (callable via daily time-driven trigger or Admin console).
 */
function runWarehouseEtl(actorLabel) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { status: 'skipped_locked', message: 'ETL dilewati karena proses lain sedang memegang ScriptLock.' };
  }
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureWarehouseSheets_(ss);

    const mart = buildStarSchemaDataMart({
      orders: readRecords_(ss.getSheetByName(SHEET_NAMES.ORDERS)),
      orderItems: readRecords_(ss.getSheetByName(SHEET_NAMES.ORDER_ITEMS)),
      variants: readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCT_VARIANTS)),
      products: readRecords_(ss.getSheetByName(SHEET_NAMES.PRODUCTS)),
      zones: readRecords_(ss.getSheetByName(SHEET_NAMES.SHIPPING_ZONES)),
      mutations: readRecords_(ss.getSheetByName(SHEET_NAMES.BANK_MUTATIONS))
    });

    const tableMap = {
      DIM_DATE: mart.dim_date,
      DIM_PRODUCT_VARIANT: mart.dim_product_variant,
      DIM_SHIPPING_ZONE: mart.dim_shipping_zone,
      DIM_PAYMENT_CHANNEL: mart.dim_payment_channel,
      FACT_ORDER_SALES: mart.fact_order_sales
    };

    WAREHOUSE_SHEET_KEYS.forEach(function (key) {
      const sheet = ss.getSheetByName(SHEET_NAMES[key]);
      const headers = SCHEMA_HEADERS[key];
      replaceSheetRecords_(sheet, headers, recordsToMatrix_(headers, tableMap[key]));
    });

    const nowIso = new Date().toISOString();
    PropertiesService.getScriptProperties().setProperty('LAST_WAREHOUSE_ETL_AT', nowIso);

    appendAuditLog_(
      ss,
      actorLabel || 'SYSTEM_ETL',
      'ETL_REFRESH',
      'FACT_ORDER_SALES',
      'STAR_SCHEMA',
      '',
      'rows=' + mart.fact_order_sales.length + ',balanced=' + mart.reconciliation.balanced,
      'Refresh Data Mart Star Schema (OLTP 3NF -> OLAP)'
    );

    SpreadsheetApp.flush();

    return {
      status: 'ok',
      last_etl_at: nowIso,
      row_counts: {
        dim_date: mart.dim_date.length,
        dim_product_variant: mart.dim_product_variant.length,
        dim_shipping_zone: mart.dim_shipping_zone.length,
        dim_payment_channel: mart.dim_payment_channel.length,
        fact_order_sales: mart.fact_order_sales.length
      },
      reconciliation: mart.reconciliation
    };
  } finally {
    lock.releaseLock();
  }
}

function runWarehouseEtlAdmin(idToken) {
  const admin = requireAdmin_(idToken);
  return runWarehouseEtl(admin.email);
}

/**
 * Reads Star Schema Data Mart tables and returns BI KPIs + chart datasets for Admin.
 */
function getAdminBiDashboard(idToken) {
  requireAdmin_(idToken);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureWarehouseSheets_(ss);

  let factRecords = readRecords_(ss.getSheetByName(SHEET_NAMES.FACT_ORDER_SALES));
  const ordersSheet = ss.getSheetByName(SHEET_NAMES.ORDERS);
  let lastEtlAt = getSecureProp_('LAST_WAREHOUSE_ETL_AT', '');

  // Auto-hydrate Star Schema once if OLTP already has orders but Data Mart is still empty.
  if (factRecords.length === 0 && ordersSheet && ordersSheet.getLastRow() > 1) {
    const initRes = runWarehouseEtl('SYSTEM_BI_INIT');
    if (initRes && initRes.last_etl_at) lastEtlAt = initRes.last_etl_at;
    factRecords = readRecords_(ss.getSheetByName(SHEET_NAMES.FACT_ORDER_SALES));
  }

  const mart = {
    dim_date: readRecords_(ss.getSheetByName(SHEET_NAMES.DIM_DATE)),
    dim_product_variant: readRecords_(ss.getSheetByName(SHEET_NAMES.DIM_PRODUCT_VARIANT)),
    dim_shipping_zone: readRecords_(ss.getSheetByName(SHEET_NAMES.DIM_SHIPPING_ZONE)),
    dim_payment_channel: readRecords_(ss.getSheetByName(SHEET_NAMES.DIM_PAYMENT_CHANNEL)),
    fact_order_sales: factRecords
  };

  const metrics = computeBiMetrics(mart);
  return {
    status: 'ok',
    last_etl_at: lastEtlAt,
    mart_row_counts: {
      dim_date: mart.dim_date.length,
      dim_product_variant: mart.dim_product_variant.length,
      dim_shipping_zone: mart.dim_shipping_zone.length,
      dim_payment_channel: mart.dim_payment_channel.length,
      fact_order_sales: mart.fact_order_sales.length
    },
    kpis: metrics.kpis,
    daily_trend: metrics.daily_trend,
    variant_utilization: metrics.variant_utilization,
    channel_breakdown: metrics.channel_breakdown,
    zone_breakdown: metrics.zone_breakdown,
    funnel: metrics.funnel
  };
}
