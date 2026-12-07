SET NOCOUNT ON;
IF @expectedDatabase IS NULL OR DB_NAME() <> @expectedDatabase
    THROW 50001, 'Connected payroll database does not match the authorized target.', 1;

DECLARE @reference varchar(35) = CONCAT('MED-', @claimId, '-', @beneficiaryId);
DECLARE @existing int;
SELECT @existing = COUNT(*)
FROM Payroll.PayslipSavingLoanDef loan
JOIN Payroll.PayslipDef pd ON pd.PayslipDefID = loan.PayslipDefID
JOIN Employee.EmployeeRule er ON er.EmployeeRuleID = pd.EmployeeRuleID
WHERE loan.Reference = @reference AND er.EmployeeID = @employeeId AND pd.WhatIfVersionID IS NULL;

IF @existing > 0
BEGIN
    SELECT CASE WHEN @existing = 1 THEN 'alreadyPosted' ELSE 'blocked' END AS status,
           CASE WHEN @existing = 1 THEN 'Loan reference already exists in Sage Payroll.'
                ELSE 'More than one loan uses this reference. Review the duplicates in Sage.' END AS message;
    RETURN;
END;

IF EXISTS (SELECT 1 FROM MedicalClaims.PayrollPosting WHERE Reference = @reference)
BEGIN
    SELECT 'blocked' AS status, 'This reference was posted before but its Sage loan is missing. Review it in Payroll.' AS message;
    RETURN;
END;

DECLARE @payslips table (PayslipDefID int PRIMARY KEY, PeriodStart date);
INSERT @payslips
SELECT DISTINCT pd.PayslipDefID, CONVERT(date, pg.StartDate)
FROM Payroll.PayslipDef pd
JOIN Employee.EmployeeRule er ON er.EmployeeRuleID = pd.EmployeeRuleID
JOIN Company.PayRunDef prd ON prd.PayRunDefID = pd.PayRunDefID
JOIN Company.PayRun pr ON pr.PayRunDefID = prd.PayRunDefID
JOIN Company.PayPeriodGen pg ON pg.PayPeriodGenID = pr.PayPeriodGenID AND pg.CompanyRuleID = er.CompanyRuleID
WHERE er.EmployeeID = @employeeId AND pd.WhatIfVersionID IS NULL AND pd.Status = 'A'
  AND pg.PeriodStatus = 'L' AND pg.CaptureStatus = 'O' AND pr.PayRunStatus = 0
  AND EXISTS (
      SELECT 1
      FROM Payroll.EmpDeductionDef ed
      JOIN Payroll.DeductionDef dd ON dd.DeductionDefID = ed.DeductionDefID
      WHERE ed.PayslipDefID = pd.PayslipDefID
      AND dd.DefCode IN ('D217','D218','D219','D224','D225','D230','D234','D235','D236','D237')
  );

IF (SELECT COUNT(*) FROM @payslips) <> 1
BEGIN
    SELECT 'blocked' AS status, 'Expected one open payslip with a configured medical advance deduction.' AS message;
    RETURN;
END;

DECLARE @payslipId int, @periodStart date, @deductionId int, @deductionCode varchar(20), @priority int;
SELECT @payslipId = PayslipDefID, @periodStart = PeriodStart FROM @payslips;
IF @startDate < @periodStart
BEGIN
    SELECT 'blocked' AS status, 'First deduction date is before the open payroll period.' AS message;
    RETURN;
END;

SELECT TOP (1) @deductionId = ed.EmpDeductionDefID, @deductionCode = dd.DefCode
FROM Payroll.EmpDeductionDef ed
JOIN Payroll.DeductionDef dd ON dd.DeductionDefID = ed.DeductionDefID
WHERE ed.PayslipDefID = @payslipId
  AND dd.DefCode IN ('D217','D218','D219','D224','D225','D230','D234','D235','D236','D237')
  AND NOT EXISTS (
      SELECT 1 FROM Payroll.PayslipSavingLoanDef used
      WHERE used.EmpDeductionDefID = ed.EmpDeductionDefID AND used.SavingLoanStatus = 'A'
  )
ORDER BY dd.DefCode, ed.EmpDeductionDefID;

IF @deductionId IS NULL
BEGIN
    SELECT 'blocked' AS status, 'No unused medical advance deduction line is available.' AS message;
    RETURN;
END;

SELECT @priority = COALESCE(MAX(DeductionPriority), 0) + 1
FROM Payroll.PayslipSavingLoanDef WHERE PayslipDefID = @payslipId;

DECLARE @newLoan table (LoanID int NOT NULL);
INSERT Payroll.PayslipSavingLoanDef (
    PayslipDefID, SavingLoanType, SavingLoanStatus, Description, Reference, DeductedViaPayroll,
    EmpDeductionDefID, PayThisPeriod, DeductionPriority, PriorityRule, InitiationDate, Instalment,
    PayoutAmount, PaidViaPayroll, InitialValue, InterestType, InterestRate, InterestOnSeparateLine,
    InterestFBCalculate, PaidInFull, UserID, LastChanged
)
OUTPUT inserted.PayslipSavingLoanDefID INTO @newLoan (LoanID)
VALUES (
    @payslipId, 'L', 'A', @description, @reference, 1, @deductionId, 0, @priority, 'A',
    @startDate, @monthlyCents / 100.0, 0, 0, @amountCents / 100.0, 'N', 0, 0, 0, 0, @actor, GETDATE()
);
INSERT MedicalClaims.PayrollPosting (
    ClaimID, BeneficiaryID, EmployeeID, LoanID, Reference, RecoveryCents, MonthlyCents, StartDate, PostedBy
)
SELECT @claimId, @beneficiaryId, @employeeId, LoanID, @reference, @amountCents, @monthlyCents, @startDate, @actor
FROM @newLoan;

SELECT 'posted' AS status, CONCAT('Loan created on deduction line ', @deductionCode, '.') AS message;
