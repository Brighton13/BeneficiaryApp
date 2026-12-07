import express from 'express';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { readFileSync } from 'node:fs';
import { calculateClaims } from './sage-medical-entitlements.js';

const source = readFileSync(new URL('./sage-medical-source.sql', import.meta.url), 'utf8');
const id = value => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
const cents = value => Number.isSafeInteger(value) && value >= 0 && value <= 999999999999;
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function callSage(url, headers, { method = 'GET', body } = {}) {
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const requestHeaders = body ? { ...headers, 'Content-Length': Buffer.byteLength(body) } : headers;

  return new Promise((resolve, reject) => {
    const outgoing = send(url, {
      method, headers: requestHeaders, agent: false, signal: AbortSignal.timeout(8000)
    }, response => {
      let content = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { content += chunk; });
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, content }));
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

function sageSession(request) {
  const api = process.env.SAGE_MEDICAL_SAGE_API || 'http://DESKTOP-2IVUK8T:9000/';
  const origins = (process.env.SAGE_MEDICAL_ORIGIN || 'http://DESKTOP-2IVUK8T,http://localhost').toLowerCase().split(',').map(value => value.trim());

  if (request.method !== 'GET' && !origins.includes((request.get('Origin') || '').toLowerCase()))
    fail(403, 'Open this page from the configured Sage site.');
  const cookie = request.get('Cookie');
  if (!cookie) fail(401, 'Sign in to Sage to continue.');
  const profile = Number(request.get('X-Sage-Profile'));
  if (profile !== 1 && profile !== 2) fail(403, 'Sage security profile unavailable.');
  const headers = { Cookie: cookie, 'Content-Type': 'application/json' };
  if (request.get('X-XSRF-TOKEN')) headers['X-XSRF-TOKEN'] = request.get('X-XSRF-TOKEN');

  return async (endpoint, options = {}) => {
    let result;
    const url = new URL(endpoint, api.endsWith('/') ? api : api + '/');
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        result = await callSage(url, headers, options);
        if (![502, 503, 504].includes(result.status) || attempt === 1) break;
      } catch (error) {
        if (attempt === 1) {
          console.warn('Sage medical claims session request failed:', endpoint, error.code || error.name);
          fail(502, 'The Sage session service is unavailable. Try again.');
        }
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if ([401, 403].includes(result.status)) fail(result.status, 'Sage denied access to medical claims.');
    if (result.status < 200 || result.status >= 300) {
      console.warn('Sage medical claims session response:', endpoint, result.status);
      fail(502, 'Sage could not validate the current session.');
    }
    try {
      return JSON.parse(result.content);
    } catch {
      fail(502, 'Sage returned an invalid session response.');
    }
  };
}

export function mountSageMedicalClaims(app, sql, getDatabaseConnection) {
  const router = express.Router();
  app.use('/api/sage-medical-claims', router);
  router.use(express.json({ limit: '16kb' }));
  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });

  function route(handler) {
    return async (request, response, next) => {
      try {
        const sage = sageSession(request);
        const [access, roles] = await Promise.all([
          sage('api/employee/getImpersonationEmployees'),
          sage('api/security/getUserRoleTypes', {
            method: 'POST', body: JSON.stringify({ value: Number(request.get('X-Sage-Profile')) })
          })
        ]);
        if (!Array.isArray(access) || !Array.isArray(roles))
          fail(502, 'Sage returned an unexpected permissions response.');
        const canReview = roles.some(role => [1, 3].includes(Number(role.roleType)));
        const employees = access.map(employee => ({
          id: Number(employee.employeeID),
          name: employee.displayName || employee.employeeName || employee.fullName || employee.employeeCode
        })).filter(employee => id(employee.id));
        await handler(request, response, { employees, canReview });
      } catch (error) {
        next(error);
      }
    };
  }

  const query = (connection, employeeId, year) => new sql.Request(connection)
    .input('employeeId', sql.Int, employeeId).input('year', sql.Int, year).query(source);

  async function load(connection, employeeId, year) {
    const { recordsets: [employees, beneficiaries, claims, allocations, rules, services] } =
      await query(connection, employeeId, year);
    if (!employees.length) fail(404, 'Employee unavailable.');
    const asNumber = (row, keys) => {
      for (const key of keys) {
        if (row[key] !== null) row[key] = Number(row[key]);
      }
    };
    asNumber(employees[0], ['companyId', 'personId']);
    for (const person of beneficiaries) asNumber(person, ['id']);
    for (const service of services) asNumber(service, ['id']);
    for (const rule of rules) asNumber(rule, ['serviceId', 'limitCents', 'employeeShareBps']);
    for (const claim of claims) {
      asNumber(claim, ['id', 'serviceId', 'billCents']);
      claim.payrollLinked = claim.payrollLinked === true || Number(claim.payrollLinked) === 1;
    }
    for (const line of allocations) asNumber(line, ['claimId', 'beneficiaryId', 'amountCents', 'reviewedCents']);
    const allocatedClaims = new Set(allocations.map(line => line.claimId));
    for (const claim of claims) {
      const names = [claim.name1, claim.name2, claim.name3, claim.name4, claim.name5].filter(Boolean);
      const bill = Number(claim.billCents);
      if (allocatedClaims.has(claim.id) || names.length !== 1 || !cents(bill) || !bill) continue;
      const matches = beneficiaries.filter(person => person.name?.trim().toLowerCase() === names[0].trim().toLowerCase());
      if (matches.length !== 1) continue;
      allocations.push({
        claimId: claim.id, beneficiaryId: matches[0].id, beneficiary: matches[0].name,
        amountCents: bill, reviewedCents: null, reviewedKey: null, automatic: true
      });
    }
    return { employee: employees[0], beneficiaries, rules, services,
      claims: calculateClaims(claims, allocations, rules) };
  }

  function selection(request, session) {
    const employeeId = Number(request.params.employeeId);
    const year = Number(request.params.year);
    if (!session.employees.some(employee => employee.id === employeeId))
      fail(403, 'Sage did not grant access to this employee.');
    if (!Number.isInteger(year) || year < 1753 || year > 9998) fail(400, 'Select a valid year.');
    return { employeeId, year };
  }

  async function write(request, session, operation) {
    if (!session.canReview) fail(403, 'A Sage People Online role is required.');
    const { employeeId, year } = selection(request, session);
    const transaction = new sql.Transaction(await getDatabaseConnection());
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      await new sql.Request(transaction).query(`
        DECLARE @result int;
        EXEC @result = sp_getapplock @Resource = 'SageMedicalClaims', @LockMode = 'Exclusive',
            @LockOwner = 'Transaction', @LockTimeout = 10000;
        IF @result < 0 THROW 50001, 'Medical claims lock unavailable', 1;
      `);
      const ledger = await load(transaction, employeeId, year);
      await operation(transaction, ledger);
      await transaction.commit();
    } catch (error) {
      await transaction.rollback().catch(() => {});
      throw error;
    }
  }

  router.get('/', route(async (_request, response, session) => response.json(session)));

  router.get('/beneficiaries/:employeeId', route(async (request, response, session) => {
    const employeeId = Number(request.params.employeeId);
    if (!session.employees.some(employee => employee.id === employeeId))
      fail(403, 'Sage did not grant access to this employee.');
    const pool = await getDatabaseConnection();
    const result = await new sql.Request(pool).input('employeeId', sql.Int, employeeId).query(`
      SELECT DISTINCT p.DisplayName AS name
      FROM Employee.Employee e
      JOIN Entity.GenEntity p ON p.GenEntityID = e.GenEntityID OR (
        p.Status = 'A' AND EXISTS (
          SELECT 1 FROM Entity.GenEntityRel r
          WHERE r.ParentGenEntityID = e.GenEntityID AND r.ChildGenEntityID = p.GenEntityID AND r.Beneficiary = 1
        )
      )
      WHERE e.EmployeeID = @employeeId AND NULLIF(LTRIM(RTRIM(p.DisplayName)), '') IS NOT NULL
      ORDER BY p.DisplayName;
    `);
    response.json(result.recordset.map(person => person.name.trim()));
  }));

  const ledgerPath = '/:employeeId/:year';
  router.get(ledgerPath, route(async (request, response, session) => {
    const { employeeId, year } = selection(request, session);
    const ledger = await load(await getDatabaseConnection(), employeeId, year);
    if (!session.canReview) {
      delete ledger.rules;
      delete ledger.services;
      for (const claim of ledger.claims) {
        for (const line of claim.lines) {
          delete line.reviewedKey;
          delete line.calculationKey;
        }
      }
    }
    response.json(ledger);
  }));

  router.post(ledgerPath + '/rules', route(async (request, response, session) => {
    const { serviceId, effectiveDate, scope, limitCents, employeeShareBps } = request.body || {};
    if (!id(serviceId)) fail(400, 'Select a valid Sage medical service.');
    if (!date(effectiveDate) || effectiveDate < '1753-01-01') fail(400, 'Enter a valid effective date.');
    if (!['employee', 'beneficiary'].includes(scope)) fail(400, 'Select who the entitlement applies to.');
    if (!(limitCents === null || cents(limitCents))) fail(400, 'Enter a valid annual limit or leave it blank.');
    if (!Number.isInteger(employeeShareBps) || employeeShareBps < 0 || employeeShareBps > 10000)
      fail(400, 'Enter an employee share from 0% to 100%.');
    await write(request, session, async (transaction, ledger) => {
      if (!ledger.services.some(service => service.id === serviceId)) fail(400, 'Select a configured Sage medical service.');
      if (ledger.rules.some(rule => rule.serviceId === serviceId && rule.effectiveDate === effectiveDate))
        fail(409, 'A version already exists for this service and date.');
      await new sql.Request(transaction)
        .input('companyId', sql.Int, ledger.employee.companyId).input('serviceId', sql.Int, serviceId)
        .input('effectiveDate', sql.Date, new Date(effectiveDate)).input('scope', sql.VarChar(11), scope)
        .input('limitCents', sql.BigInt, limitCents).input('share', sql.Int, employeeShareBps)
        .query(`INSERT MedicalClaims.ServiceRule (CompanyID, ServiceID, EffectiveDate, Scope, LimitCents, EmployeeShareBps)
                VALUES (@companyId, @serviceId, @effectiveDate, @scope, @limitCents, @share)`);
    });
    response.sendStatus(204);
  }));

  router.put(ledgerPath + '/claims/:claimId/allocation', route(async (request, response, session) => {
    const claimId = Number(request.params.claimId);
    const { lines } = request.body || {};
    if (!Array.isArray(lines) || !lines.length || lines.length > 5 ||
        lines.some(line => !line || !id(line.beneficiaryId) || !cents(line.amountCents) || !line.amountCents) ||
        new Set(lines.map(line => line.beneficiaryId)).size !== lines.length)
      fail(400, 'Enter up to five different beneficiaries and a positive amount for each.');
    await write(request, session, async (transaction, ledger) => {
      const claim = ledger.claims.find(item => item.id === claimId);
      if (!claim) fail(404, 'Claim unavailable.');
      if (claim.recordedNames.length <= 1 && lines.length !== 1)
        fail(400, 'Assign this claim to exactly one beneficiary.');
      if (lines.reduce((total, line) => total + line.amountCents, 0) !== claim.billCents ||
          lines.some(line => !ledger.beneficiaries.some(person => person.id === line.beneficiaryId)))
        fail(400, 'Allocate the full bill to the employee or their beneficiaries.');
      if (claim.lines.length === lines.length && lines.every(line => claim.lines.some(existing =>
        !existing.automatic && existing.beneficiaryId === line.beneficiaryId && existing.amountCents === line.amountCents)))
        return;
      const changes = new sql.Request(transaction).input('claimId', sql.Int, claimId);
      const values = lines.map((line, index) => {
        changes.input('beneficiary' + index, sql.Int, line.beneficiaryId);
        changes.input('amount' + index, sql.BigInt, line.amountCents);
        return '(@claimId, @beneficiary' + index + ', @amount' + index + ')';
      });
      await changes.query(`
        DELETE FROM MedicalClaims.Deduction WHERE ClaimID = @claimId;
        DELETE FROM MedicalClaims.Allocation WHERE ClaimID = @claimId;
        INSERT MedicalClaims.Allocation (ClaimID, BeneficiaryID, AmountCents)
        VALUES ${values.join(', ')};
      `);
    });
    response.sendStatus(204);
  }));

  router.put(ledgerPath + '/claims/:claimId/deductions/:beneficiaryId', route(async (request, response, session) => {
    const claimId = Number(request.params.claimId);
    const beneficiaryId = Number(request.params.beneficiaryId);
    const { amountCents, calculationKey } = request.body || {};
    if (!cents(amountCents)) fail(400, 'Enter a valid deduction amount.');
    await write(request, session, async (transaction, ledger) => {
      const line = ledger.claims.find(claim => claim.id === claimId)?.lines.find(item => item.beneficiaryId === beneficiaryId);
      if (!line || !line.excessCents || line.calculationKey !== calculationKey)
        fail(409, 'The claim calculation changed. Reload it before reviewing the deduction.');
      if (amountCents > line.calculatedCents) fail(400, 'The deduction cannot exceed the calculated employee share.');
      await new sql.Request(transaction).input('claimId', sql.Int, claimId)
        .input('beneficiaryId', sql.Int, beneficiaryId).input('calculated', sql.BigInt, line.calculatedCents)
        .input('amount', sql.BigInt, amountCents).input('calculationKey', sql.VarChar(128), calculationKey)
        .input('allocated', sql.BigInt, line.amountCents).input('automatic', sql.Bit, Boolean(line.automatic))
        .query(`
          IF @automatic = 1
            INSERT MedicalClaims.Allocation (ClaimID, BeneficiaryID, AmountCents)
            VALUES (@claimId, @beneficiaryId, @allocated);
          UPDATE MedicalClaims.Deduction SET CalculatedCents = @calculated, AmountCents = @amount,
                 CalculationKey = @calculationKey, ReviewedAt = SYSUTCDATETIME()
          WHERE ClaimID = @claimId AND BeneficiaryID = @beneficiaryId;
          IF @@ROWCOUNT = 0
            INSERT MedicalClaims.Deduction (ClaimID, BeneficiaryID, CalculatedCents, AmountCents, CalculationKey)
            VALUES (@claimId, @beneficiaryId, @calculated, @amount, @calculationKey);
        `);
    });
    response.sendStatus(204);
  }));

  router.use((error, _request, response, _next) => {
    if (!error.status) console.error('Sage medical claims request failed:', error.message);
    response.status(error.status || 500).json({
      message: error.status && error.status < 500 ? error.message :
        (error.status && [502, 503].includes(error.status) ? error.message : 'Sage medical claims are unavailable.')
    });
  });
}
