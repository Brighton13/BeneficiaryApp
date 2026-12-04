import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

const digest = value => createHash('sha256').update(value).digest();

export function requireMedicalClaimsAccess(request, response, next) {
  response.set('Cache-Control', 'no-store');
  const user = process.env.MEDICAL_CLAIMS_REPORT_USER || "admin";
  const password = process.env.MEDICAL_CLAIMS_REPORT_PASSWORD || "Admin123!";
  if (!user || !password)
    return response.status(503).json({ message: 'Medical claims reporting access has not been configured.' });

  const match = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(request.get('Authorization') || '');
  if (!match || !timingSafeEqual(digest(Buffer.from(match[1], 'base64')), digest(`${user}:${password}`))) {
    response.set('WWW-Authenticate', 'Basic realm="Medical Claims Reporting", charset="UTF-8"');
    return response.status(401).json({ message: 'Medical claims reporting credentials are required.' });
  }
  next();
}

export function mountMedicalClaims(app, sql, getDatabaseConnection) {
  const statement = readFileSync(new URL('./medical-claims.sql', import.meta.url), 'utf8');

  app.get('/beneficiary-app/medical-claims/api', requireMedicalClaimsAccess, async (request, response) => {
    const date = request.query.cycleDate;
    const period = request.query.period ?? 'month';
    const id = request.query.row === undefined ? null : Number(request.query.row);
    if (period !== 'month' && period !== 'year')
      return response.status(400).json({ message: 'Select a monthly or yearly reporting period.' });
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))
      return response.status(400).json({ message: 'Select a valid reporting date.' });
    const parsed = new Date(date);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date ||
        date < '1753-01-01' || date > (period === 'year' ? '9998-12-31' : '9999-11-30'))
      return response.status(400).json({ message: 'Select a valid reporting date.' });
    if (id !== null && (!Number.isInteger(id) || id <= 0 || id > 2147483647))
      return response.status(400).json({ message: 'Invalid report row.' });

    try {
      const pool = await getDatabaseConnection();
      const result = await pool.request()
        .input('cycleDate', sql.Date, parsed)
        .input('fullYear', sql.Bit, period === 'year')
        .input('reportId', sql.Int, id)
        .query(statement);
      return response.json(result.recordset);
    } catch (error) {
      console.error('Medical claims report query failed:', error.message);
      return response.status(502).json({ message: 'Unable to load medical claim data from Sage.' });
    }
  });
}
