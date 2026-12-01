/**
 * Tests.gs
 * Quick internal self-tests runnable directly from the Google Apps Script editor.
 */

function runSelfTests() {
  const results = [];

  function check(name, cond) {
    results.push({ name: name, pass: Boolean(cond) });
    if (!cond) throw new Error('SelfTest failed: ' + name);
  }

  check('calculateVariantAvailableQuota computes held vs free quota', (function () {
    const avail = calculateVariantAvailableQuota(
      [{ variant_id: 'V1', quota: 3 }],
      [{ order_id: 'O1', status: 'PENDING_PAYMENT' }, { order_id: 'O2', status: 'EXPIRED' }],
      [{ order_id: 'O1', variant_id: 'V1', qty: 2 }, { order_id: 'O2', variant_id: 'V1', qty: 1 }],
      STATUS_HOLDS_QUOTA
    );
    return avail.V1.available === 1;
  })());

  check('allocateUniqueOrderCode returns smallest free unique code', (function () {
    const alloc = allocateUniqueOrderCode(135000, [135001], 1, 999);
    return alloc.unique_code === 2 && alloc.expected_amount === 135002;
  })());

  check('generateDynamicQrisPayload produces valid CRC-16', (function () {
    const sample = '00020101021126570011ID.DANA.WWW011893600915000000000102150000000000000010303UMI51440014ID.CO.QRIS.WWW0215ID00000000000010303UMI5204839853033605802ID5919OFFICIAL MERCH EVENT6007BANDUNG6105401546304ABCD';
    const dyn = generateDynamicQrisPayload(sample, 135002);
    return dyn.indexOf('54061350025802ID') !== -1 && dyn.slice(-4) === computeCrc16Ccitt(dyn.slice(0, -4));
  })());

  check('validateOrderTransition enforces state diagram', (function () {
    return validateOrderTransition('PENDING_PAYMENT', 'PAID').ok && !validateOrderTransition('PENDING_PAYMENT', 'SHIPPED').ok;
  })());

  return { status: 'ok', passed: results.length, failed: 0, checks: results };
}
