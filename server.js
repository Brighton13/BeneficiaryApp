import express from 'express';
import sql from 'mssql/msnodesqlv8.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mountMedicalClaims, requireMedicalClaimsAccess } from './medical-claims.js';

import { mountSageMedicalClaims } from './sage-medical-api.js';
import { mountLeaveNotificationSettings } from './leave-notification-settings.js';
import { startLeaveNotifications } from './leave-notification-worker.js';

const app = express();
const port = Number(process.env.PORT || 4179);

mountLeaveNotificationSettings(app, sql, getDatabaseConnection);
mountSageMedicalClaims(app, sql, getDatabaseConnection);
mountMedicalClaims(app, sql, getDatabaseConnection);
app.get('/beneficiary-app/medical-claims', requireMedicalClaimsAccess, (_request, response) => {
  response.sendFile(path.join(buildDirectory, 'index.html'));
});
app.use('/beneficiary-app/medical-claims/api', (_request, response) => {
  response.set('Cache-Control', 'no-store').status(404).json({ message: 'Medical claims report endpoint not found.' });
});

app.use((request, response, next) => {
  const requestOrigin = request.headers.origin;
  if (requestOrigin) {
    response.setHeader('Access-Control-Allow-Origin', requestOrigin);
    response.setHeader('Vary', 'Origin');
  } else {
    response.setHeader('Access-Control-Allow-Origin', '*');
  }
  response.setHeader('Access-Control-Allow-Credentials', 'true');
  response.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-XSRF-TOKEN,x-xsrf-token,X-Requested-With');

  if (request.method === 'OPTIONS')
    return response.sendStatus(204);

  next();
});
const directory = path.dirname(fileURLToPath(import.meta.url));
const buildDirectory = path.join(directory, 'dist');
const databasePool = new sql.ConnectionPool({
  server: process.env.SAGE_SQL_SERVER || 'DESKTOP-2IVUK8T\\DEVELOPMENTS',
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
    databaseConnection = databasePool.connect().catch(error => {
      databaseConnection = undefined;
      throw error;
    });
  return databaseConnection;
}

app.get('/health', (_request, response) => response.json({ status: 'ok' }));

app.get('/api/beneficiaries/:employeeId', async (request, response) => {
  const employeeId = Number(request.params.employeeId);
  if (!Number.isSafeInteger(employeeId) || employeeId <= 0)
    return response.status(400).json({ message: 'A valid employee ID is required.' });

  try {
    const pool = await getDatabaseConnection();
    const employeeResult = await pool.request()
      .input('employeeId', sql.Int, employeeId)
      .query(`
        SELECT TOP (1) GenEntityID
        FROM [Employee].[Employee]
        WHERE EmployeeID = @employeeId
      `);

    const parentGenEntityID = employeeResult.recordset.length > 0
      ? employeeResult.recordset[0].GenEntityID
      : employeeId;

    const result = await pool.request()
      .input('parentGenEntityID', sql.Int, parentGenEntityID)
      .query(`
        SELECT DISTINCT
          relationship.ParentGenEntityID AS parentGenEntityID,
          parentEntity.DisplayName AS parentDisplayName,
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
        FROM [Entity].[GenEntityRel] AS relationship
        INNER JOIN [Entity].[GenEntity] AS parentEntity
          ON parentEntity.GenEntityID = relationship.ParentGenEntityID
        INNER JOIN [Entity].[GenEntity] AS beneficiary
          ON beneficiary.GenEntityID = relationship.ChildGenEntityID
        WHERE relationship.ParentGenEntityID = @parentGenEntityID
          AND relationship.Beneficiary = 1
          AND beneficiary.Status = 'A'
        ORDER BY beneficiary.DisplayName
      `);

    return response.json(result.recordset);
  } catch (error) {
    console.error('Beneficiary database query failed:', error.message);
    return response.status(502).json({ message: 'Unable to load beneficiaries from Sage.' });
  }
});

app.use('/beneficiary-app', express.static(buildDirectory));
app.get('/beneficiary-app/*', (_request, response) => {
  response.sendFile(path.join(buildDirectory, 'index.html'));
});

startLeaveNotifications(sql, getDatabaseConnection);

app.listen(port, () => {
  console.log(`Beneficiary app server listening on port ${port}`);
});

process.on('SIGINT', () => databasePool.close().finally(() => process.exit(0)));
process.on('SIGTERM', () => databasePool.close().finally(() => process.exit(0)));
