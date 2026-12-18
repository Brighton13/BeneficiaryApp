import express from 'express';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { readFileSync } from 'node:fs';
import { calculateClaims } from './sage-medical-entitlements.js';

const source = readFileSync(new URL('./sage-medical-source.sql', import.meta.url), 'utf8');
const postPayroll = readFileSync(new URL('./sage-medical-post-payroll.sql', import.meta.url), 'utf8');
const payrollTestDatabase = 'NPAHRM_MedicalLoanTest';

function payrollTarget(databaseName) {
  if (databaseName === payrollTestDatabase) return 'test';
  const production = process.env.SAGE_MEDICAL_PAYROLL_PRODUCTION_DATABASE?.trim() || 'NPAHRM';
  return databaseName === production ? 'production' : null;
}

async function mayPostPayroll(target, actor, sql, connection) {
  if (!actor || !target) return false;
  if (target === 'test') return true;
  const { recordset } = await new sql.Request(connection).input('actor', sql.VarChar(32), actor).query(`
    SELECT CASE WHEN COUNT(DISTINCT CASE
      WHEN assignment.RoleType = 1 AND role.RoleName = 'HR' THEN 'hr'
      WHEN assignment.RoleType = 2 AND role.RoleName = 'ESS' THEN 'ess'
      WHEN assignment.RoleType = 1 AND RTRIM(role.RoleName) LIKE '% Province' THEN 'province'
    END) = 3 THEN 1 ELSE 0 END AS authorized
    FROM Security.VIPUser account
    JOIN Security.UserRoles assignment ON assignment.VIPUserID = account.VIPUserID
    JOIN Security.Role role ON role.RoleID = assignment.RoleID
    WHERE account.VIPUserName = @actor AND account.Status = 'A'
      AND (account.StartDate IS NULL OR CAST(account.StartDate AS date) <= CAST(GETDATE() AS date))
      AND (account.EndDate IS NULL OR CAST(account.EndDate AS date) >= CAST(GETDATE() AS date));
  `);
  return Number(recordset[0]?.authorized) === 1;
}

async function payrollActor(session) {
  const user = await session.sage('api/userInfo/getUserInfoByUserName/');
  const actor = typeof user?.userName === 'string' ? user.userName.trim() : '';
  return actor.length > 0 && actor.length <= 32 ? actor : null;
}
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

export function sageSession(request) {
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

  function route(handler, { useHrDirectory = true } = {}) {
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
        const employees = new Map();
        function addEmployee(employee, employeeId) {
          const key = Number(employeeId);
          if (!id(key)) return;
          const prior = employees.get(key);
          const code = employee.employeeCode || prior?.code;
          const name = employee.displayName || employee.employeeName || employee.fullName || prior?.name || code || String(key);
          employees.set(key, code ? { id: key, name, code } : { id: key, name });
        }
        for (const employee of access) addEmployee(employee, employee.employeeID);

        let directoryRestricted = false;
        if (canReview && useHrDirectory) {
          let directory;
          try {
            directory = await sage('api/employee/getAllEmployees/none');
          } catch (error) {
            if (error.status !== 403) throw error;
            directoryRestricted = true;
          }
          if (!directoryRestricted) {
            if (!Array.isArray(directory)) fail(502, 'Sage returned an unexpected employee directory response.');
            for (const employee of directory) addEmployee(employee, employee.employeeID ?? employee.id);
          }
        }
        const employeeList = [...employees.values()].sort((left, right) => left.name.localeCompare(right.name));
        await handler(request, response, { employees: employeeList, canReview, sage, ...(directoryRestricted ? { directoryRestricted } : {}) });
      } catch (error) {
        next(error);
      }
    };
  }

  const query = (connection, employeeId, year) => new sql.Request(connection)
    .input('employeeId', sql.Int, employeeId).input('year', sql.Int, year).query(source);

  async function load(connection, employeeId, year) {
    const { recordsets: [employees, beneficiaries, claims, allocations, rules, services, repayments = []] } =
      await query(connection, employeeId, year);
    if (!employees.length) fail(404, 'Employee unavailable.');
    const asNumber = (row, keys) => {
      for (const key of keys) {
        if (row[key] != null) row[key] = Number(row[key]);
      }
    };
    asNumber(employees[0], ['companyId', 'personId']);
    for (const person of beneficiaries) asNumber(person, ['id']);
    for (const service of services) asNumber(service, ['id']);
    for (const rule of rules) {
      asNumber(rule, ['serviceId', 'limitCents', 'employeeShareBps']);
      rule.active = rule.active === undefined || rule.active === true || Number(rule.active) === 1;
    }
    for (const claim of claims) {
      asNumber(claim, ['id', 'serviceId', 'billCents']);
      claim.payrollLinked = claim.payrollLinked === true || Number(claim.payrollLinked) === 1;
    }
    for (const line of allocations) asNumber(line, ['claimId', 'beneficiaryId', 'amountCents', 'reviewedCents', 'monthlyCents', 'payrollLoanCount', 'payrollLoanMatchesPlan', 'paidCents']);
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
    for (const payment of repayments) asNumber(payment, ['claimId', 'beneficiaryId', 'amountCents']);
    return { employee: employees[0], beneficiaries, rules, services, repayments,
      claims: calculateClaims(claims, allocations, rules) };
  }

  async function searchDirectory(session, field, text) {
    const records = await session.sage('api/employee/getAllEmployeesFilter/' + field + '/' + encodeURIComponent(text) + '/none');
    if (!Array.isArray(records)) fail(502, 'Sage returned an unexpected employee directory response.');
    return records;
  }

  function validSearch(text) {
    return typeof text === 'string' && text.length > 0 && text.length <= 100 &&
      !/[\x00-\x1f\x7f/\\]/.test(text) && !/^\.+$/.test(text);
  }

  async function selection(request, session) {
    const employeeId = Number(request.params.employeeId);
    const year = Number(request.params.year);
    if (!Number.isInteger(year) || year < 1753 || year > 9998) fail(400, 'Select a valid year.');
    let authorized = id(employeeId) && session.employees.some(employee => employee.id === employeeId);
    if (!authorized && id(employeeId) && session.canReview) {
      const pool = await getDatabaseConnection();
      const { recordset: [employee] } = await new sql.Request(pool).input('employeeId', sql.Int, employeeId)
        .query('SELECT EmployeeCode AS code FROM Employee.Employee WHERE EmployeeID = @employeeId;');
      const code = employee?.code?.trim();
      if (validSearch(code)) {
        try {
          const directory = await searchDirectory(session, 'employeeCode', code);
          authorized = directory.some(row => Number(row.employeeID ?? row.id) === employeeId);
        } catch (error) {
          if (error.status !== 403) throw error;
        }
      }
    }
    if (!authorized) fail(403, 'Sage did not grant access to this employee.');
    return { employeeId, year };
  }

  async function write(request, session, operation) {
    if (!session.canReview) fail(403, 'A Sage People Online role is required.');
    const { employeeId, year } = await selection(request, session);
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

  router.get('/', route(async (_request, response, session) => {
    const { employees, canReview, directoryRestricted } = session;
    response.json({ employees, canReview, directoryRestricted });
  }));

  router.get('/employee-search', route(async (request, response, session) => {
    if (!session.canReview) fail(403, 'A Sage People Online role is required.');
    const text = typeof request.query.q === 'string' ? request.query.q.trim() : '';
    if (!validSearch(text) || text.length < 2) fail(400, 'Enter at least two letters or digits.');
    const rows = await searchDirectory(session, 'searchAllFields', text);
    const matches = new Map();
    for (const row of rows) {
      const employeeId = Number(row.employeeID ?? row.id);
      const code = row.employeeCode;
      const name = row.displayName || row.employeeName || row.fullName || code;
      if (id(employeeId) && name) matches.set(employeeId, { id: employeeId, name, code });
    }
    response.json([...matches.values()].slice(0, 100));
  }, { useHrDirectory: false }));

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
  }, { useHrDirectory: false }));

  const ledgerPath = '/:employeeId/:year';
  router.get(ledgerPath, route(async (request, response, session) => {
    const { employeeId, year } = await selection(request, session);
    const connection = await getDatabaseConnection();
    const ledger = await load(connection, employeeId, year);
    ledger.payrollTarget = payrollTarget(ledger.employee.databaseName);
    ledger.isTestPayroll = ledger.employee.databaseName === payrollTestDatabase;
    ledger.canPostPayroll = session.canReview && (
      ledger.payrollTarget === 'test' ||
      (ledger.payrollTarget === 'production' && await mayPostPayroll('production', await payrollActor(session).catch(error => {
        console.warn('Unable to verify Sage payroll posting access:', error.status || error.name);
        return null;
      }), sql, connection))
    );
    delete ledger.employee.databaseName;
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

  router.post(ledgerPath + '/payroll-post', route(async (request, response, session) => {
    const { lines } = request.body || {};
    if (!Array.isArray(lines) || !lines.length || lines.length > 10 ||
        lines.some(line => !line || !id(line.claimId) || !id(line.beneficiaryId) || typeof line.calculationKey !== 'string' ||
          !cents(line.amountCents) || !cents(line.monthlyCents) || !date(line.startDate)) ||
        new Set(lines.map(line => line.claimId + ':' + line.beneficiaryId)).size !== lines.length)
      fail(400, 'Select up to ten distinct claim lines to post.');
    if (!session.canReview) fail(403, 'A Sage People Online role is required.');
    const { employeeId } = await selection(request, session);
    const actor = await payrollActor(session);
    if (!actor) fail(403, 'The Sage user could not be verified for payroll posting.');

    const results = [];
    await write(request, session, async (transaction, ledger) => {
      const target = payrollTarget(ledger.employee.databaseName);
      if (!target) fail(403, 'Direct payroll posting is not configured for this database.');
      if (!await mayPostPayroll(target, actor, sql, transaction)) fail(403, 'Your Sage account is not authorized to post production payroll loans.');

      for (const item of lines) {
        const claim = ledger.claims.find(claim => claim.id === item.claimId);
        const line = claim?.lines.find(line => line.beneficiaryId === item.beneficiaryId);
        const reference = 'MED-' + item.claimId + '-' + item.beneficiaryId;
        if (line?.payrollLoanCount > 0) {
          const status = line.payrollLoanCount === 1 && line.payrollLoanMatchesPlan ? 'alreadyPosted' : 'blocked';
          results.push({ reference, status, message: status === 'alreadyPosted'
            ? 'Loan already exists in Sage Payroll.' : 'Review the existing loan reference in Sage Payroll.' });
          continue;
        }
        if (!line?.ready || line.calculationKey !== item.calculationKey || !line.monthlyCents ||
            line.reviewedCents !== item.amountCents || line.monthlyCents !== item.monthlyCents ||
            line.startDate !== item.startDate) {
          results.push({ reference, status: 'blocked', message: 'Review and save the current recovery plan before posting.' });
          continue;
        }

        const result = await new sql.Request(transaction)
          .input('employeeId', sql.Int, employeeId).input('claimId', sql.Int, item.claimId)
          .input('beneficiaryId', sql.Int, item.beneficiaryId)
          .input('description', sql.VarChar(100), (line.beneficiary + ' - ' + claim.service + ' claim ' + claim.id).slice(0, 100))
          .input('amountCents', sql.BigInt, line.reviewedCents).input('monthlyCents', sql.BigInt, line.monthlyCents)
          .input('startDate', sql.Date, new Date(line.startDate)).input('actor', sql.VarChar(32), actor)
          .input('expectedDatabase', sql.NVarChar(128), ledger.employee.databaseName)
          .query(postPayroll);
        results.push({ reference, ...result.recordset[0] });
      }
    });
    response.json({ results });
  }));

  router.post(ledgerPath + '/rules', route(async (request, response, session) => {
    const { serviceId, effectiveDate, scope, limitCents, employeeShareBps, active = true } = request.body || {};
    if (typeof active !== 'boolean') fail(400, 'Select Active or Inactive.');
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
        .input('limitCents', sql.BigInt, limitCents).input('share', sql.Int, employeeShareBps).input('active', sql.Bit, active)
        .query(`INSERT MedicalClaims.ServiceRule (CompanyID, ServiceID, EffectiveDate, Scope, LimitCents, EmployeeShareBps, IsActive)
                VALUES (@companyId, @serviceId, @effectiveDate, @scope, @limitCents, @share, @active)`);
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
      if (claim.lines.some(line => line.payrollLoanCount > 0))
        fail(409, 'This claim is linked to a payroll loan. Keep its original allocation for reconciliation.');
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
    const { amountCents, calculationKey, monthlyCents, startDate } = request.body || {};
    const hasSchedule = amountCents > 0;
    if (hasSchedule && (!cents(monthlyCents) || !monthlyCents || monthlyCents > amountCents ||
        !date(startDate) || startDate < '1753-01-01'))
      fail(400, 'Enter a start date and a monthly instalment greater than zero and within the approved recovery.');
    if (!cents(amountCents)) fail(400, 'Enter a valid deduction amount.');
    await write(request, session, async (transaction, ledger) => {
      const line = ledger.claims.find(claim => claim.id === claimId)?.lines.find(item => item.beneficiaryId === beneficiaryId);
      if (!line || !line.excessCents || line.calculationKey !== calculationKey)
        fail(409, 'The claim calculation changed. Reload it before reviewing the deduction.');
      if (line.payrollLoanCount > 0)
        fail(409, 'This recovery is linked to a Sage payroll loan. Review changes in Payroll.');
      if (amountCents > line.calculatedCents) fail(400, 'The deduction cannot exceed the calculated employee share.');
      await new sql.Request(transaction).input('claimId', sql.Int, claimId)
        .input('beneficiaryId', sql.Int, beneficiaryId).input('calculated', sql.BigInt, line.calculatedCents)
        .input('amount', sql.BigInt, amountCents).input('calculationKey', sql.VarChar(128), calculationKey)
        .input('monthly', sql.BigInt, hasSchedule ? monthlyCents : null)
        .input('startDate', sql.Date, hasSchedule ? new Date(startDate) : null)
        .input('allocated', sql.BigInt, line.amountCents).input('automatic', sql.Bit, Boolean(line.automatic))
        .query(`
          IF @automatic = 1
            INSERT MedicalClaims.Allocation (ClaimID, BeneficiaryID, AmountCents)
            VALUES (@claimId, @beneficiaryId, @allocated);
          UPDATE MedicalClaims.Deduction SET CalculatedCents = @calculated, AmountCents = @amount,
                 CalculationKey = @calculationKey, MonthlyCents = @monthly, StartDate = @startDate, ReviewedAt = SYSUTCDATETIME()
          WHERE ClaimID = @claimId AND BeneficiaryID = @beneficiaryId;
          IF @@ROWCOUNT = 0
            INSERT MedicalClaims.Deduction (ClaimID, BeneficiaryID, CalculatedCents, AmountCents, CalculationKey, MonthlyCents, StartDate)
            VALUES (@claimId, @beneficiaryId, @calculated, @amount, @calculationKey, @monthly, @startDate);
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
