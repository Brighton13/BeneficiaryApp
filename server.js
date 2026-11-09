import express from 'express';
import sql from 'mssql/msnodesqlv8.js';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const app = express();
const port = Number(process.env.BENEFICIARY_API_PORT || process.env.PORT || 4179);
const directory = path.dirname(fileURLToPath(import.meta.url));
const buildDirectory = path.join(directory, 'dist');
const sageApiBaseUrl = (process.env.SAGE_API_BASE_URL || 'http://MUPUMA-7:9000').replace(/\/+$/, '');
const allowedUiOrigins = new Set(
  (process.env.SAGE_UI_ORIGINS || process.env.SAGE_UI_ORIGIN || 'http://mupuma-7')
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean)
);
const allowedParentEntityIds = new Set(
  (process.env.BENEFICIARY_ALLOWED_PARENT_ENTITY_IDS || process.env.BENEFICIARY_ALLOWED_EMPLOYEE_IDS || '')
    .split(',')
    .map((entityId) => Number(entityId.trim()))
    .filter((entityId) => Number.isSafeInteger(entityId) && entityId > 0)
);
const databasePool = new sql.ConnectionPool({
  server: process.env.SAGE_SQL_SERVER || 'MUPUMA-7\\MSSQLSERVER2',
  database: process.env.SAGE_SQL_DATABASE || 'NPAHRM',
  driver: 'msnodesqlv8',
  options: {
    trustedConnection: true,
    trustServerCertificate: true
  }
});

let databaseConnection;

function getDatabaseConnection() {
  if (!databaseConnection)
    databaseConnection = databasePool.connect();
  return databaseConnection;
}

app.use((request, response, next) => {
  const origin = request.get('Origin');
  if (origin && allowedUiOrigins.has(origin)) {
    response.set('Access-Control-Allow-Origin', origin);
    response.set('Access-Control-Allow-Credentials', 'true');
    response.vary('Origin');
  } else if (origin && request.method === 'OPTIONS') {
    return response.sendStatus(403);
  }

  if (!origin || allowedUiOrigins.has(origin)) {
    response.set('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
    const requestedHeaders = request.get('Access-Control-Request-Headers');
    if (requestedHeaders)
      response.set('Access-Control-Allow-Headers', requestedHeaders);
  }

  if (request.method === 'OPTIONS')
    return response.sendStatus(204);

  next();
});

async function sageGet(request, endpoint) {
  const headers = { Accept: 'application/json' };
  if (request.headers.cookie)
    headers.cookie = request.headers.cookie;
  if (request.headers.authorization)
    headers.authorization = request.headers.authorization;

  return fetch(new URL(endpoint, sageApiBaseUrl + '/'), { headers });
}

export async function resolveLoggedInEntity(request) {
  if (!request.headers.cookie && !request.headers.authorization)
    return { status: 401 };

  try {
    const response = await sageGet(request, '/api/userInfo/getUserInfoByUserName/');
    if (response.status === 401 || response.status === 403) {
      console.warn(`Sage identity lookup rejected the request with HTTP ${response.status}.`);
      return { status: 401 };
    }
    if (!response.ok) {
      console.error(`Sage identity lookup failed with HTTP ${response.status}.`);
      return { status: 502 };
    }

    const user = await response.json();
    const entityID = Number(user.entityID ?? user.genEntityID ?? user.GenEntityID);
    const employeeID = Number(user.employeeID ?? user.EmployeeID);
    if (!Number.isSafeInteger(entityID) || entityID <= 0) {
      console.error(`Sage identity response did not contain a valid entity ID. Fields returned: ${Object.keys(user).join(', ') || '(none)'}.`);
      return { status: 502 };
    }

    return { status: 200, entityID, employeeID: Number.isSafeInteger(employeeID) && employeeID > 0 ? employeeID : null };
  } catch (error) {
    console.error('Sage identity lookup could not be completed:', error.message);
    return { status: 502 };
  }
}

export async function authorizeEmployee(request, employeeID) {
  if (!request.headers.cookie && !request.headers.authorization)
    return 401;
  if (!Number.isSafeInteger(Number(employeeID)) || Number(employeeID) <= 0)
    return 403;

  try {
    const response = await sageGet(request, '/api/employee/getImpersonationEmployees');
    if (response.status === 401 || response.status === 403)
      return 401;
    if (!response.ok)
      return 502;

    const employees = await response.json();
    if (!Array.isArray(employees))
      return 502;
    const employee = employees.find((item) => Number(item.employeeID) === Number(employeeID));
    return employee && employee.createClaimsWorkflowItem === true && employee.canStartWorkflow === true ? 200 : 403;
  } catch {
    return 502;
  }
}

export async function getBeneficiariesForEntity(parentGenEntityID) {
  const pool = await getDatabaseConnection();
  const result = await pool.request()
    .input('parentGenEntityID', sql.Int, parentGenEntityID)
    .query(`
      SELECT DISTINCT
        relationship.ChildGenEntityID AS parentGenEntityID,
        employeeEntity.GenEntityID AS ownerGenEntityID,
        employeeEntity.DisplayName AS parentDisplayName,
        beneficiary.GenEntityID AS genEntityID,
        beneficiary.DisplayName AS displayName,
        beneficiary.FirstName AS firstName,
        beneficiary.LastName AS lastName,
        beneficiary.EntityCode AS entityCode,
        relationship.GenEntityRelTypeID AS relationshipTypeID,
        beneficiary.EmailAddress AS emailAddress,
        beneficiary.CellNumber AS cellNumber,
        beneficiary.HomeNumber AS homeNumber,
        beneficiary.WorkNumber AS workNumber,
        relationship.EmergencyContact AS emergencyContact,
        beneficiary.Status AS status
      FROM [NPAHRM].[Entity].[GenEntityRel] AS relationship
      INNER JOIN [NPAHRM].[Entity].[GenEntity] AS employeeEntity
        ON employeeEntity.GenEntityID = relationship.ChildGenEntityID
      INNER JOIN [NPAHRM].[Entity].[GenEntity] AS beneficiary
        ON beneficiary.GenEntityID = relationship.ParentGenEntityID
      WHERE relationship.ChildGenEntityID = @parentGenEntityID
        AND relationship.Beneficiary = 1
        AND beneficiary.Status = 'A'
      ORDER BY beneficiary.DisplayName
    `);

  return result.recordset;
}

app.get('/health', (_request, response) => response.json({ status: 'ok' }));

app.get('/api/beneficiaries/current', async (request, response) => {
  const identity = await resolveLoggedInEntity(request);
  let parentGenEntityID;

  if (identity.status === 200) {
    const authorization = await authorizeEmployee(request, identity.employeeID);
    if (authorization !== 200)
      return response.status(authorization).json({ message: authorization === 401 ? 'A valid Sage login is required.' : authorization === 403 ? 'The signed-in user is not authorized to create claims.' : 'Unable to verify Sage claim permissions.' });

    parentGenEntityID = identity.entityID;
  } else {
    const requestedEntityID = Number(request.query.entityID);
    if (!Number.isSafeInteger(requestedEntityID) || requestedEntityID <= 0 || requestedEntityID > 2147483647 || !allowedParentEntityIds.has(requestedEntityID))
      return response.status(identity.status).json({ message: identity.status === 401 ? 'A valid Sage login is required.' : 'Unable to verify the logged-in Sage user.' });

    parentGenEntityID = requestedEntityID;
  }

  try {
    return response.json(await getBeneficiariesForEntity(parentGenEntityID));
  } catch (error) {
    console.error('Beneficiary database query failed:', error.message);
    return response.status(502).json({ message: 'Unable to load beneficiaries from Sage.' });
  }
});

app.get('/api/beneficiaries/:parentGenEntityID', async (request, response) => {
  const parentGenEntityID = Number(request.params.parentGenEntityID);
  if (!Number.isSafeInteger(parentGenEntityID) || parentGenEntityID <= 0 || parentGenEntityID > 2147483647)
    return response.status(400).json({ message: 'A valid parent entity ID is required.' });

  if (allowedParentEntityIds.size === 0)
    return response.status(503).json({ message: 'Beneficiary parent entity access is not configured.' });

  if (!allowedParentEntityIds.has(parentGenEntityID))
    return response.status(403).json({ message: 'Beneficiary access is not allowed for this entity.' });

  try {
    return response.json(await getBeneficiariesForEntity(parentGenEntityID));
  } catch (error) {
    console.error('Beneficiary database query failed:', error.message);
    return response.status(502).json({ message: 'Unable to load beneficiaries from Sage.' });
  }
});

app.use('/beneficiary-app', express.static(buildDirectory));
app.get('/beneficiary-app/*', (_request, response) => {
  response.sendFile(path.join(buildDirectory, 'index.html'));
});

export { app, databasePool };

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  app.listen(port, '0.0.0.0', () => {
    console.log(`Beneficiary app server listening on 0.0.0.0:${port}`);
  });
}