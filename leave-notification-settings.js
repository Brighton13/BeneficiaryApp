import express from 'express';
import { sageSession } from './sage-medical-api.js';
import { emailAddress, mailConfigured } from './leave-notification-mail.js';

export function mountLeaveNotificationSettings(app, sql, getDatabaseConnection) {
  const router = express.Router();
  app.use('/api/sage-medical-claims/leave-notifications', router);
  router.use(express.json({ limit: '16kb' }));
  router.use(async (request, response, next) => {
    response.set('Cache-Control', 'no-store');
    try {
      const sage = sageSession(request);
      const user = await sage('api/userInfo/getUserInfoByUserName/');
      const actor = typeof user?.userName === 'string' ? user.userName.trim() : '';
      const employeeId = Number(user?.employeeID);
      if (!actor || actor.length > 32 || !Number.isSafeInteger(employeeId) || employeeId <= 0 || employeeId > 2147483647)
        return response.status(403).json({ message: 'A Sage HR employee account is required.' });

      const pool = await getDatabaseConnection();
      const { recordset: [company] } = await pool.request().input('actor', sql.VarChar(32), actor)
        .input('employeeId', sql.Int, employeeId).query(`
          SELECT e.CompanyID AS id, c.CompanyCode AS code
          FROM Security.VIPUser account
          JOIN Employee.Employee e ON e.GenEntityID = account.GenEntityID AND e.EmployeeID = @employeeId
          JOIN Company.Company c ON c.CompanyID = e.CompanyID
          WHERE account.VIPUserName = @actor AND account.Status = 'A'
            AND (account.StartDate IS NULL OR CAST(account.StartDate AS date) <= CAST(GETDATE() AS date))
            AND (account.EndDate IS NULL OR CAST(account.EndDate AS date) >= CAST(GETDATE() AS date))
            AND EXISTS (
              SELECT 1 FROM Security.UserRoles a JOIN Security.Role r ON r.RoleID = a.RoleID
              WHERE a.VIPUserID = account.VIPUserID AND a.RoleType = 1 AND r.RoleName = 'HR'
            );
        `);
      if (!company) return response.status(403).json({ message: 'Only Sage HR users can manage their company’s leave notifications.' });
      request.leaveNotificationSettings = { actor, company, pool };
      next();
    } catch (error) { next(error); }
  });

  router.get('/', async (request, response, next) => {
    try {
      const { company, pool } = request.leaveNotificationSettings;
      const { recordset: [settings] } = await pool.request().input('companyId', sql.Int, Number(company.id)).query(`
        SELECT CASE WHEN EnabledAt IS NULL THEN 0 ELSE 1 END AS enabled, IncludeApplicant AS includeApplicant,
          Recipients AS recipients
        FROM LeaveNotifications.Settings WHERE CompanyID = @companyId;
      `);
      response.json({ company: company.code, deliveryConfigured: mailConfigured(),
        enabled: Number(settings?.enabled) === 1, includeApplicant: Number(settings?.includeApplicant) === 1,
        recipients: settings ? JSON.parse(settings.recipients) : [] });
    } catch (error) { next(error); }
  });

  router.post('/', async (request, response, next) => {
    const { enabled, includeApplicant, recipients } = request.body || {};
    if (typeof enabled !== 'boolean' || typeof includeApplicant !== 'boolean' ||
        !Array.isArray(recipients) || recipients.length > 25 || recipients.some(address => !emailAddress(address)) ||
        (enabled && !includeApplicant && !recipients.length))
      return response.status(400).json({ message: 'Enter up to 25 valid email addresses, or include the applicant.' });
    if (enabled && !mailConfigured())
      return response.status(503).json({ message: 'Configure SMTP delivery before enabling leave notifications.' });

    const { actor, company, pool } = request.leaveNotificationSettings;
    try {
      await pool.request().input('companyId', sql.Int, Number(company.id))
        .input('enabled', sql.Bit, enabled).input('includeApplicant', sql.Bit, includeApplicant)
        .input('recipients', sql.NVarChar(sql.MAX), JSON.stringify([...new Set(recipients.map(emailAddress))]))
        .input('actor', sql.VarChar(32), actor).query(`
          SET XACT_ABORT ON;
          BEGIN TRANSACTION;
          DECLARE @lock int;
          EXEC @lock = sp_getapplock @Resource='SageLeaveNotificationQueue', @LockMode='Exclusive',
            @LockOwner='Transaction', @LockTimeout=10000;
          IF @lock < 0 THROW 50001, 'Leave notification settings are busy.', 1;
          UPDATE LeaveNotifications.Settings SET IncludeApplicant=@includeApplicant, Recipients=@recipients,
            EnabledAt=CASE WHEN @enabled=0 THEN NULL ELSE COALESCE(EnabledAt,SYSDATETIME()) END,
            UpdatedBy=@actor, UpdatedAt=SYSUTCDATETIME() WHERE CompanyID=@companyId;
          IF @@ROWCOUNT = 0
            INSERT LeaveNotifications.Settings (CompanyID, EnabledAt, IncludeApplicant, Recipients, UpdatedBy)
            VALUES (@companyId, CASE WHEN @enabled=1 THEN SYSDATETIME() END, @includeApplicant, @recipients, @actor);
          IF @enabled=0
            UPDATE d SET Status='cancelled', UpdatedAt=SYSUTCDATETIME()
            FROM LeaveNotifications.Delivery d JOIN LeaveNotifications.Approval a ON a.ProcessID=d.ProcessID
            WHERE a.CompanyID=@companyId AND d.Status='pending';
          COMMIT;
        `);
      response.sendStatus(204);
    } catch (error) { next(error); }
  });

  router.use((error, _request, response, _next) => {
    if (!error.status) console.warn('Leave notification settings failed:', error.number || error.code || error.name);
    response.status(error.status || 500).json({
      message: error.status ? error.message : 'Unable to load or save leave notification settings.'
    });
  });
}
