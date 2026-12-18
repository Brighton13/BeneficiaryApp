import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { mountSageMedicalClaims } from '../sage-medical-api.js';

async function listen(app, cleanup) {
  const server = app.listen(0, '127.0.0.1');
  cleanup.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

test('Sage claims API checks the session, employee access, and reviewer role', async context => {
  const sage = express();
  sage.use(express.json());
  sage.use((request, response, next) => {
    if (['sage=self-service', 'sage=people-online'].includes(request.headers.cookie)) next();
    else response.sendStatus(401);
  });
  let transientFailures = 1;
  sage.get('/api/employee/getImpersonationEmployees', (_request, response) => {
    if (transientFailures > 0) {
      transientFailures--;
      return response.sendStatus(503);
    }
    response.json([{ employeeID: 7, employeeName: 'Employee' }]);
  });
  let directoryDenied = false;
  sage.get('/api/employee/getAllEmployees/none', (request, response) => {
    assert.equal(request.headers.cookie, 'sage=people-online');
    if (directoryDenied) return response.sendStatus(403);
    response.json([{ id: '8', displayName: 'HR Employee', employeeCode: 'EMP008' }]);
  });
  sage.get('/api/employee/getAllEmployeesFilter/:field/:value/none', (request, response) => {
    assert.equal(request.headers.cookie, 'sage=people-online');
    const allowed = request.params.value === 'Zambia' || request.params.value === 'EMP010';
    response.json(allowed ? [{ id: 10, displayName: 'Zambia Reviewer', employeeCode: 'EMP010' }] : []);
  });
  sage.post('/api/security/getUserRoleTypes', (request, response) => {
    assert.equal(request.body.value, 2);
    response.json([{ roleType: request.headers.cookie === 'sage=people-online' ? 1 : 2 }]);
  });

  let postingUser = 'hr-reviewer';
  let hasPostingRoles = false;
  sage.get('/api/userInfo/getUserInfoByUserName/', (_request, response) => {
    response.json({ userName: postingUser });
  });
  const submittedRules = [];
  let databaseName = 'NPAHRM_MedicalLoanTest';
  let recoveryPlan;
  const submittedRecoveries = [];
  let payrollLoanCount = 0;
  let databaseAllowed = false;
  class Request {
    constructor() { this.inputs = {}; }
    input(name, _type, value) { this.inputs[name] = value; return this; }
    async query(statement) {
      if (statement.includes('sp_getapplock')) return {};
      if (statement.includes('INSERT MedicalClaims.ServiceRule')) {
        submittedRules.push(this.inputs);
        return {};
      }
      if (statement.includes('SELECT EmployeeCode AS code')) {
        return { recordset: [{ code: this.inputs.employeeId === 10 ? 'EMP010' : 'EMP009' }] };
      }
      if (statement.includes('SELECT DISTINCT p.DisplayName AS name')) {
        assert.equal(this.inputs.employeeId, 7);
        return { recordset: [{ name: 'Employee' }, { name: 'Beneficiary ' }] };
      }
      if (statement.includes('FROM Security.VIPUser account')) {
        assert.equal(this.inputs.actor, 'hr-reviewer');
        assert.match(statement, /RoleName = 'HR'/);
        assert.match(statement, /RoleName = 'ESS'/);
        assert.match(statement, /% Province/);
        return { recordset: [{ authorized: hasPostingRoles ? 1 : 0 }] };
      }
      if (statement.includes('INSERT Payroll.PayslipSavingLoanDef')) {
        assert.equal(this.inputs.expectedDatabase, databaseName);
        assert.equal(this.inputs.actor, 'hr-reviewer');
        assert.equal(this.inputs.amountCents, 60000);
        assert.equal(this.inputs.monthlyCents, 30000);
        payrollLoanCount = 1;
        return { recordset: [{ status: 'posted', message: 'Loan created.' }] };
      }
      if (statement.includes('UPDATE MedicalClaims.Deduction')) {
        recoveryPlan = this.inputs;
        submittedRecoveries.push(this.inputs);
        return {};
      }
      assert.match(statement, /INTO #claims/);
      return { recordsets: [
        [{ companyId: '1', personId: '13', databaseName }],
        [{ id: '13', name: 'Employee' }],
        [
          { id: '9', serviceId: '3', billCents: '60000', payrollLinked: '0' },
          { id: '10', serviceId: '3', billCents: '120000', payrollLinked: '1', date: '2026-12-07' }
        ],
        [
          { claimId: '9', beneficiaryId: '13', beneficiary: 'Employee', amountCents: '60000', reviewedCents: null },
          { claimId: '10', beneficiaryId: '13', beneficiary: 'Employee', amountCents: '120000',
            reviewedCents: recoveryPlan?.amount ?? null, reviewedKey: recoveryPlan?.calculationKey ?? null,
            monthlyCents: recoveryPlan?.monthly, startDate: recoveryPlan?.startDate.toISOString().slice(0,10),
            payrollLoanCount, payrollLoanMatchesPlan: payrollLoanCount }
        ],
        [{ serviceId: '3', scope: 'beneficiary', effectiveDate: '2026-01-01', limitCents: '60000', employeeShareBps: '10000' }],
        [{ id: '3', name: 'Dental' }]
      ] };
    }
  }
  class Transaction {
    async begin() {}
    async commit() {}
    async rollback() {}
  }
  const sql = { Request, Transaction, ISOLATION_LEVEL: {}, VarChar() {}, NVarChar() {} };
  const app = express();
  mountSageMedicalClaims(app, sql, () => {
    assert.equal(databaseAllowed, true, 'Unauthorized requests must stop before SQL');
    return {};
  });
  const sageUrl = await listen(sage, context);
  const origin = await listen(app, context);
  process.env.SAGE_MEDICAL_SAGE_API = sageUrl;
  process.env.SAGE_MEDICAL_ORIGIN = origin;
  context.after(() => {
    delete process.env.SAGE_MEDICAL_SAGE_API;
    delete process.env.SAGE_MEDICAL_ORIGIN;
    delete process.env.SAGE_MEDICAL_PAYROLL_PRODUCTION_DATABASE;
  });

  const endpoint = origin + '/api/sage-medical-claims';
  const headers = { Cookie: 'sage=self-service', 'X-Sage-Profile': '2', Origin: origin,
    'Content-Type': 'application/json' };
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint, { headers: { ...headers, Cookie: 'sage=expired' } })).status, 401);
  const selfService = await fetch(endpoint, { headers });
  assert.deepEqual(await selfService.json(), { canReview: false, employees: [{ id: 7, name: 'Employee' }] });
  assert.equal((await fetch(endpoint + '/8/2026', { headers })).status, 403);
  assert.equal((await fetch(endpoint + '/beneficiaries/8', { headers })).status, 403);
  const peopleOnline = await fetch(endpoint, { headers: { ...headers, Cookie: 'sage=people-online' } });
  assert.deepEqual(await peopleOnline.json(), {
    canReview: true, employees: [{ id: 7, name: 'Employee' }, { id: 8, name: 'HR Employee', code: 'EMP008' }]
  });
  directoryDenied = true;
  const restricted = await fetch(endpoint, { headers: { ...headers, Cookie: 'sage=people-online' } });
  assert.deepEqual(await restricted.json(), {
    canReview: true, directoryRestricted: true, employees: [{ id: 7, name: 'Employee' }]
  });
  directoryDenied = false;

  const body = JSON.stringify({ serviceId: 10, effectiveDate: '2026-01-01',
    scope: 'employee', limitCents: 10000, employeeShareBps: 5000 });
  const path = endpoint + '/7/2026/rules';
  assert.equal((await fetch(path, { method: 'POST', headers, body })).status, 403);
  assert.equal((await fetch(path, {
    method: 'POST', headers: { ...headers, Cookie: 'sage=people-online', Origin: 'https://other.example' }, body
  })).status, 403);

  databaseAllowed = true;
  const people = await fetch(endpoint + '/beneficiaries/7', { headers });
  assert.equal(people.status, 200);
  assert.deepEqual(await people.json(), ['Employee', 'Beneficiary']);
  const reviewer = { ...headers, Cookie: 'sage=people-online' };
  assert.equal((await fetch(endpoint + '/8/2026', { headers: reviewer })).status, 200);
  assert.equal((await fetch(endpoint + '/9/2026', { headers: reviewer })).status, 403);
  assert.equal((await fetch(endpoint + '/employee-search?q=Zambia', { headers })).status, 403);
  const searched = await fetch(endpoint + '/employee-search?q=Zambia', { headers: reviewer });
  assert.deepEqual(await searched.json(), [{ id: 10, name: 'Zambia Reviewer', code: 'EMP010' }]);
  assert.equal((await fetch(endpoint + '/10/2026', { headers: reviewer })).status, 200);
  assert.equal((await fetch(endpoint + '/beneficiaries/8', { headers: reviewer })).status, 403);
  const ledger = await (await fetch(endpoint + '/7/2026', { headers: reviewer })).json();
  assert.equal(ledger.services[0].id, 3);
  assert.equal(ledger.claims[0].lines[0].beneficiaryId, 13);
  assert.equal(ledger.claims[0].payrollLinked, false);
  const dental = await fetch(path, {
    method: 'POST', headers: reviewer, body: JSON.stringify({
      serviceId: ledger.services[0].id, effectiveDate: '2026-12-07',
      scope: 'beneficiary', limitCents: 60000, employeeShareBps: 10000
    })
  });
  assert.equal(dental.status, 204);
  assert.equal(submittedRules[0].serviceId, 3);
  assert.equal(submittedRules[0].limitCents, 60000);
  assert.equal(submittedRules[0].share, 10000);
  const recoveryPath = endpoint + '/7/2026/claims/10/deductions/13';
  const recovery = {
    amountCents: 60000, monthlyCents: 30000, startDate: '2026-12-31',
    calculationKey: ledger.claims[1].lines[0].calculationKey
  };
  const saveRecovery = values => fetch(recoveryPath, {
    method: 'PUT', headers: reviewer, body: JSON.stringify(values)
  });
  assert.equal((await saveRecovery({ ...recovery, monthlyCents: 61000 })).status, 400);
  assert.equal((await saveRecovery({ ...recovery, startDate: null })).status, 400);
  assert.equal((await saveRecovery(recovery)).status, 204);
  assert.equal(submittedRecoveries[0].amount, 60000);
  assert.equal(submittedRecoveries[0].monthly, 30000);
  assert.equal(submittedRecoveries[0].startDate.toISOString().slice(0, 10), '2026-12-31');
  payrollLoanCount = 1;
  assert.equal((await saveRecovery(recovery)).status, 409);
  assert.equal(submittedRecoveries.length, 1);

  payrollLoanCount = 0;
  const post = (values, sessionHeaders = reviewer) => fetch(endpoint + '/7/2026/payroll-post', {
    method: 'POST', headers: sessionHeaders, body: JSON.stringify({ lines: [{ ...values, claimId: 10, beneficiaryId: 13 }] })
  });
  assert.equal((await post(recovery, headers)).status, 403);
  databaseName = 'NPAHRM';
  assert.equal((await post(recovery)).status, 403);
  process.env.SAGE_MEDICAL_PAYROLL_PRODUCTION_DATABASE = 'NPAHRM';
  assert.equal((await post(recovery)).status, 403);
  assert.equal((await (await fetch(endpoint + '/7/2026', { headers: reviewer })).json()).canPostPayroll, false);
  hasPostingRoles = true;
  assert.equal((await (await fetch(endpoint + '/7/2026', { headers: reviewer })).json()).canPostPayroll, true);
  assert.equal((await (await post({ ...recovery, monthlyCents: 20000 })).json()).results[0].status, 'blocked');
  assert.equal((await (await post(recovery)).json()).results[0].status, 'posted');
  assert.equal((await (await post(recovery)).json()).results[0].status, 'alreadyPosted');
});
