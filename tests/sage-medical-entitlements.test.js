import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateClaims } from '../sage-medical-entitlements.js';

const claim = (id, serviceId, billCents = 8000) => ({ id, serviceId, billCents, date: '2026-01-01', payrollLinked: true });
const allocation = (claimId, beneficiaryId, amountCents = 8000) => ({
  claimId, beneficiaryId, amountCents, reviewedCents: null, reviewedKey: null
});
const rule = (serviceId, scope, employeeShareBps) => ({
  serviceId, scope, employeeShareBps, limitCents: 10000, effectiveDate: '2026-01-01'
});

test('beneficiaries have independent dental caps and share an outpatient cap', () => {
  const claims = [claim(1, 10), claim(2, 10), claim(3, 10), claim(4, 20), claim(5, 20), claim(6, 20)];
  const allocations = [allocation(1, 1), allocation(2, 2), allocation(3, 2),
    allocation(4, 1), allocation(5, 2), allocation(6, 2)];
  const result = calculateClaims(claims, allocations, [rule(10, 'beneficiary', 10000), rule(20, 'employee', 5000)]);
  assert.deepEqual(result.map(item => item.lines.map(line => [line.excessCents, line.calculatedCents])),
    [[[0, 0]], [[0, 0]], [[6000, 6000]], [[0, 0]], [[6000, 3000]], [[8000, 4000]]]);
});

test('an unresolved earlier allocation prevents later deductions from overstating remaining entitlement', () => {
  const claims = [claim(1, 10), claim(2, 10), claim(3, 20)];
  const result = calculateClaims(claims, [allocation(2, 2), allocation(3, 2)],
    [rule(10, 'beneficiary', 5000), rule(20, 'employee', 5000)]);
  assert.match(result[0].reasons.join(), /Beneficiary missing/);
  assert.match(result[1].reasons.join(), /earlier claims/);
  assert.equal(result[2].lines[0].usedCents, 8000);
});

test('each allocated beneficiary gets a separate result and a changed rule invalidates a review', () => {
  const claims = [claim(1, 10, 24000)];
  const allocations = [allocation(1, 1, 12000), allocation(1, 2, 12000)];
  const rules = [rule(10, 'beneficiary', 5000)];
  const first = calculateClaims(claims, allocations, rules)[0];
  assert.deepEqual(first.lines.map(line => line.calculatedCents), [1000, 1000]);
  allocations[0].reviewedCents = 750;
  allocations[0].reviewedKey = first.lines[0].calculationKey;
  assert.equal(calculateClaims(claims, allocations, rules)[0].lines[0].ready, true);
  assert.equal(calculateClaims(claims, allocations, [rule(10, 'beneficiary', 10000)])[0].lines[0].ready, false);
});

test('claims awaiting payroll linkage stay visible and do not consume entitlement', () => {
  const claims = [{ ...claim(1, 10), payrollLinked: false }, claim(2, 10)];
  const result = calculateClaims(claims, [allocation(1, 1), allocation(2, 1)], [rule(10, 'employee', 10000)]);
  assert.match(result[0].reasons.join(), /Awaiting/);
  assert.equal(result[1].lines[0].usedCents, 8000);
});

test('a claim before the first effective rule does not block a later eligible Dental claim', () => {
  const claims = [
    { ...claim(4, 3, 21400), date: '2026-12-03' },
    { ...claim(10, 3, 100000), date: '2026-12-04' }
  ];
  const rules = [{ ...rule(3, 'beneficiary', 10000), effectiveDate: '2026-12-04', limitCents: 60000 }];
  const result = calculateClaims(claims, [allocation(10, 1, 100000)], rules);
  assert.match(result[0].reasons.join(), /No entitlement rule/);
  assert.deepEqual(result[1].reasons, []);
  assert.equal(result[1].lines[0].usedCents, 60000);
  assert.equal(result[1].lines[0].excessCents, 40000);
  assert.equal(result[1].lines[0].calculatedCents, 40000);
});

test('blocked Dental claims show provable excess until the earlier bill is split', () => {
  const claims = [claim(4, 3, 21400), claim(10, 3, 100000), claim(11, 3, 90000)];
  const lines = [allocation(10, 1, 100000), allocation(11, 1, 90000)];
  const rules = [{ ...rule(3, 'beneficiary', 10000), limitCents: 60000 }];
  const result = calculateClaims(claims, lines, rules);
  assert.deepEqual(result.slice(1).map(item => item.blockingClaimId), [4, 4]);
  assert.deepEqual(result.slice(1).map(item => item.lines[0].minimumExcessCents), [40000, 90000]);
  assert.equal(result[1].lines[0].calculatedCents, undefined);
  const split = calculateClaims(claims, [...lines, allocation(4, 1, 10000), allocation(4, 2, 11400)], rules);
  assert.deepEqual(split.slice(1).map(item => item.lines[0].calculatedCents), [50000, 90000]);
});

test('a bill without a named beneficiary uses the shared employee cap and does not block later claims', () => {
  const claims = [claim(5, 2, 30000), claim(6, 2, 10000), claim(7, 2, 27000)];
  const lines = [allocation(5, 1, 30000), allocation(7, 1, 27000)];
  const rules = [{ ...rule(2, 'employee', 5000), limitCents: 2500000 }];
  const result = calculateClaims(claims, lines, rules);
  assert.equal(result[1].unallocatedExcessCents, 0);
  assert.deepEqual(result[2].reasons, []);
  assert.equal(result[2].lines[0].usedCents, 27000);
  assert.equal(result[2].lines[0].excessCents, 0);
  const tighter = calculateClaims(claims, lines, [{ ...rules[0], limitCents: 60000 }]);
  assert.equal(tighter[2].lines[0].excessCents, 7000);
});

test('inactive rule versions stop usage until reactivation while preserving earlier usage', () => {
  const active = rule(10, 'beneficiary', 10000);
  const off = { ...active, effectiveDate: '2026-02-01', active: false };
  const backOn = { ...active, effectiveDate: '2026-03-01', active: true };
  const claims = [claim(1, 10), { ...claim(2, 10), date: '2026-02-10' },
    { ...claim(3, 10), date: '2026-03-10' }];
  const result = calculateClaims(claims, [allocation(1, 1), allocation(2, 1), allocation(3, 1)],
    [backOn, off, active]);
  assert.equal(result[0].lines[0].usedCents, 8000);
  assert.match(result[1].reasons.join(), /inactive/);
  assert.equal(result[1].lines[0].calculatedCents, undefined);
  assert.equal(result[2].lines[0].usedCents, 2000);
  assert.equal(result[2].lines[0].excessCents, 6000);
});
