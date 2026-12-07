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
  sage.post('/api/security/getUserRoleTypes', (request, response) => {
    assert.equal(request.body.value, 2);
    response.json([{ roleType: request.headers.cookie === 'sage=people-online' ? 1 : 2 }]);
  });

  const submittedRules = [];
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
      if (statement.includes('SELECT DISTINCT p.DisplayName AS name')) {
        assert.equal(this.inputs.employeeId, 7);
        return { recordset: [{ name: 'Employee' }, { name: 'Beneficiary ' }] };
      }
      assert.match(statement, /INTO #claims/);
      return { recordsets: [
        [{ companyId: '1', personId: '13' }],
        [{ id: '13', name: 'Employee' }],
        [{ id: '9', serviceId: '3', billCents: '60000', payrollLinked: '0' }],
        [{ claimId: '9', beneficiaryId: '13', beneficiary: 'Employee', amountCents: '60000', reviewedCents: null }],
        [],
        [{ id: '3', name: 'Dental' }]
      ] };
    }
  }
  class Transaction {
    async begin() {}
    async commit() {}
    async rollback() {}
  }
  const sql = { Request, Transaction, ISOLATION_LEVEL: {}, VarChar() {} };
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
  assert.equal((await peopleOnline.json()).canReview, true);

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
});
