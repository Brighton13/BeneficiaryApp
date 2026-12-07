import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalRecipients, leavePdf } from '../leave-notification-mail.js';

test('leave notifications add the applicant only when requested and deduplicate addresses', () => {
  const recipients = ['HR@example.invalid', ' payroll@example.invalid ', ''];
  assert.deepEqual(approvalRecipients(recipients, false, 'ed@example.invalid'),
    ['hr@example.invalid', 'payroll@example.invalid']);
  assert.deepEqual(approvalRecipients(recipients, true, 'HR@example.invalid'),
    ['hr@example.invalid', 'payroll@example.invalid']);
  assert.deepEqual(approvalRecipients(recipients, true, 'ed@example.invalid'),
    ['hr@example.invalid', 'payroll@example.invalid', 'ed@example.invalid']);
});

test('the approved leave attachment is a PDF', async () => {
  const pdf = await leavePdf({ processId: 13, employeeName: 'Test employee', employeeCode: 'EMP001',
    leaveType: 'Annual leave', fromDate: '2026-12-01', toDate: '2026-12-03', units: 3, approvedDate: '2026-11-28' });
  assert.ok(pdf.length > 1000);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
});
