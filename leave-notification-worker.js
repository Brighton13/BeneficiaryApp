import { approvalRecipients, deliverApproval, mailConfigured } from './leave-notification-mail.js';

export function startLeaveNotifications(sql, getDatabaseConnection) {
  if (!mailConfigured()) return;
  let busy = false;

  async function enqueue(pool) {
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const { recordset } = await new sql.Request(tx).query(`
        DECLARE @lock int;
        EXEC @lock = sp_getapplock @Resource='SageLeaveNotificationQueue', @LockMode='Exclusive',
          @LockOwner='Transaction', @LockTimeout=0;
        IF @lock < 0
        BEGIN
          SELECT TOP (0) ProcessID AS processId FROM Workflow.Process;
          RETURN;
        END;
        SELECT TOP (25) p.ProcessID AS processId, settings.CompanyID AS companyId, settings.Recipients AS recipients,
          settings.IncludeApplicant AS includeApplicant, person.EmailAddress AS applicantEmail,
          person.DisplayName AS employeeName, employee.EmployeeCode AS employeeCode, lt.ShortDescription AS leaveType,
          CONVERT(char(10), t.FromDate, 23) AS fromDate, CONVERT(char(10), t.ToDate, 23) AS toDate,
          t.UnitsTaken AS units, CONVERT(char(10), p.EndDate, 23) AS approvedDate
        FROM LeaveNotifications.Settings settings
        JOIN Employee.Employee employee ON employee.CompanyID = settings.CompanyID
        JOIN Entity.GenEntity person ON person.GenEntityID = employee.GenEntityID
        JOIN Workflow.Process p ON p.ApplicantEmployeeID = employee.EmployeeID
        JOIN Leave.LeaveTransaction t ON t.ProcessID = p.ProcessID
        JOIN Leave.LeaveType lt ON lt.LeaveTypeID = t.LeaveTypeID
        WHERE p.WorkflowTypeID = 1 AND p.ProcessStatus = 8 AND t.TransactionStatus = 1
          AND ISNULL(t.Cancelled, 0) = 0 AND ISNULL(t.CancelTransactionID, 0) = 0
          AND p.EndDate >= settings.EnabledAt
          AND NOT EXISTS (SELECT 1 FROM LeaveNotifications.Approval a WHERE a.ProcessID = p.ProcessID)
        ORDER BY p.EndDate, p.ProcessID;
      `);
      for (const row of recordset) {
        const { companyId, recipients, applicantEmail, includeApplicant, ...details } = row;
        const recipientsToNotify = approvalRecipients(JSON.parse(recipients),
          includeApplicant === true || Number(includeApplicant) === 1, applicantEmail);
        await new sql.Request(tx).input('processId', sql.Int, Number(details.processId))
          .input('companyId', sql.Int, Number(companyId)).input('details', sql.NVarChar(sql.MAX), JSON.stringify(details))
          .query('INSERT LeaveNotifications.Approval (ProcessID, CompanyID, Details) VALUES (@processId, @companyId, @details);');
        for (const recipient of recipientsToNotify) {
          await new sql.Request(tx).input('processId', sql.Int, Number(details.processId))
            .input('recipient', sql.VarChar(254), recipient)
            .query('INSERT LeaveNotifications.Delivery (ProcessID, Recipient) VALUES (@processId, @recipient);');
        }
      }
      await tx.commit();
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  }

  async function deliverNext(pool) {
    const { recordset: [delivery] } = await pool.request().query(`
      UPDATE LeaveNotifications.Delivery SET Status = 'review', UpdatedAt = SYSUTCDATETIME()
      WHERE Status = 'sending' AND UpdatedAt < DATEADD(minute, -10, SYSUTCDATETIME());

      DECLARE @picked table (DeliveryID int, ProcessID int, Recipient varchar(254), Attempts int);
      ;WITH nextDelivery AS (
        SELECT TOP (1) d.DeliveryID
        FROM LeaveNotifications.Delivery d WITH (UPDLOCK, READPAST, ROWLOCK)
        JOIN LeaveNotifications.Approval a ON a.ProcessID = d.ProcessID
        JOIN LeaveNotifications.Settings s ON s.CompanyID = a.CompanyID AND s.EnabledAt IS NOT NULL
        WHERE d.Status = 'pending' AND d.NextAttemptAt <= SYSUTCDATETIME()
        ORDER BY d.DeliveryID
      )
      UPDATE d SET Status = 'sending', Attempts = Attempts + 1, UpdatedAt = SYSUTCDATETIME()
        OUTPUT inserted.DeliveryID, inserted.ProcessID, inserted.Recipient, inserted.Attempts INTO @picked
      FROM LeaveNotifications.Delivery d JOIN nextDelivery p ON p.DeliveryID = d.DeliveryID;
      SELECT p.*, a.Details FROM @picked p JOIN LeaveNotifications.Approval a ON a.ProcessID = p.ProcessID;
    `);
    if (!delivery) return false;

    let status = 'sent';
    try {
      await deliverApproval(delivery.Recipient, JSON.parse(delivery.Details));
    } catch (error) {
      const code = Number(error.responseCode);
      status = code >= 400 && code < 500 && delivery.Attempts < 4 ? 'pending' : 'review';
      console.warn('Leave approval delivery failed:', delivery.DeliveryID, error.responseCode || error.code || error.name);
    }
    await pool.request().input('id', sql.Int, Number(delivery.DeliveryID)).input('status', sql.VarChar(10), status).query(`
      UPDATE LeaveNotifications.Delivery SET Status = @status, UpdatedAt = SYSUTCDATETIME(),
        NextAttemptAt = DATEADD(minute, 5, SYSUTCDATETIME())
      WHERE DeliveryID = @id AND Status = 'sending';
    `);
    return true;
  }

  async function poll() {
    if (busy) return;
    busy = true;
    try {
      const pool = await getDatabaseConnection();
      await enqueue(pool);
      for (let i = 0; i < 10; i++) {
        if (!await deliverNext(pool)) break;
      }
    } catch (error) {
      console.warn('Leave notification worker failed:', error.number || error.code || error.name);
    } finally {
      busy = false;
    }
  }

  setInterval(poll, 60000).unref();
  void poll();
}
