SET NOCOUNT ON;

DECLARE @periodStart date = DATEFROMPARTS(YEAR(@cycleDate), CASE WHEN @fullYear = 1 THEN 1 ELSE MONTH(@cycleDate) END, 1);
DECLARE @periodEnd date = DATEADD(month, CASE WHEN @fullYear = 1 THEN 12 ELSE 1 END, @periodStart);

WITH sourceClaims AS (
  SELECT claim.ClaimID, claim.ReceiptNumber, header.DateSubmitted,
    employee.EmployeeID, employee.EmployeeCode, person.DisplayName,
    company.CompanyCode, company.CompanyCCY, claimType.ClaimTypeID,
    fields.serviceId, service.Description AS serviceDescription,
    fields.bill, fields.entitlement, fields.employeeContribution, fields.employerContribution
  FROM Workflow.ClaimHeader header
  JOIN Workflow.ClaimType claimType ON claimType.ClaimTypeID = header.ClaimTypeID
  JOIN Workflow.Claim claim ON claim.ClaimHeaderID = header.ClaimHeaderID
  LEFT JOIN Workflow.GroupedClaim groupedClaim ON groupedClaim.GroupedClaimID = header.GroupedClaimID
  JOIN Workflow.Process workflow ON workflow.ProcessID = COALESCE(header.ProcessID, groupedClaim.ProcessID)
  JOIN Employee.Employee employee ON employee.EmployeeID = workflow.ApplicantEmployeeID
  JOIN Entity.GenEntity person ON person.GenEntityID = employee.GenEntityID
  JOIN Company.Company company ON company.CompanyID = claimType.CompanyID
  OUTER APPLY (
    SELECT
      MAX(CASE WHEN field.LookupDefinitionID IS NOT NULL
        AND LTRIM(RTRIM(field.FieldAlias)) LIKE 'Type of Service%'
        THEN TRY_CONVERT(int, item.Value) END) AS serviceId,
      MAX(CASE WHEN LTRIM(RTRIM(field.FieldAlias)) = 'Total Medical Bill'
        THEN COALESCE(TRY_CONVERT(decimal(18,4), item.Value), item.CalculatedValue) END) AS bill,
      MAX(CASE WHEN LTRIM(RTRIM(field.FieldAlias)) = 'Claim Entitlement'
        THEN item.CalculatedValue END) AS entitlement,
      MAX(CASE WHEN LTRIM(RTRIM(field.FieldAlias)) = 'Employee Contribution'
        THEN item.CalculatedValue END) AS employeeContribution,
      MAX(CASE WHEN LTRIM(RTRIM(field.FieldAlias)) = 'Employer Contribution'
        THEN item.CalculatedValue END) AS employerContribution
    FROM Workflow.ClaimCustomValue item
    JOIN Workflow.ClaimUnitInputDisplay field ON field.ClaimUnitInputDisplayID = item.ClaimUnitInputDisplayID
    WHERE item.ClaimID = claim.ClaimID AND field.ClaimTypeID = claimType.ClaimTypeID
  ) fields
  LEFT JOIN dbo.LookupItem service ON service.LookupItemID = fields.serviceId
  WHERE claimType.Code = 'MED001'
    AND header.DateSubmitted >= @periodStart AND header.DateSubmitted < @periodEnd
    AND header.PayslipID IS NOT NULL AND header.PayslipLineID IS NOT NULL
)
SELECT *,
  MIN(ClaimID) OVER (PARTITION BY EmployeeID, ClaimTypeID, serviceId) AS reportId,
  CASE WHEN bill IS NULL OR entitlement IS NULL THEN NULL
    WHEN bill <= entitlement THEN bill ELSE entitlement END AS used,
  CASE WHEN bill IS NULL OR entitlement IS NULL THEN NULL
    WHEN bill > entitlement THEN bill - entitlement ELSE 0 END AS excess
INTO #medicalReportClaims
FROM sourceClaims;

IF @reportId IS NOT NULL
BEGIN
  SELECT ClaimID AS id, COALESCE(NULLIF(ReceiptNumber, ''), CONVERT(varchar(12), ClaimID)) AS reference,
    CONVERT(char(10), DateSubmitted, 23) AS submissionDate, bill AS claimed, entitlement AS threshold,
    used, excess, employeeContribution, employerContribution
  FROM #medicalReportClaims
  WHERE reportId = @reportId
  ORDER BY DateSubmitted, ClaimID;
END
ELSE
BEGIN
  SELECT reportId AS id, EmployeeCode AS employeeCode, DisplayName AS employeeName,
    CompanyCode AS company, CompanyCCY AS currency, COALESCE(serviceDescription, 'Unspecified') AS claimType,
    CASE WHEN @fullYear = 0 THEN CONVERT(char(7), @periodStart, 126) END AS reportMonth,
    YEAR(@periodStart) AS reportYear,
    CASE WHEN COUNT(entitlement) = COUNT(*) AND MIN(entitlement) = MAX(entitlement) THEN MAX(entitlement) END AS threshold,
    CASE WHEN COUNT(bill) = COUNT(*) THEN SUM(bill) END AS claimed,
    CASE WHEN COUNT(used) = COUNT(*) THEN SUM(used) END AS used,
    CASE WHEN COUNT(excess) = COUNT(*) THEN SUM(excess) END AS excess,
    CASE WHEN COUNT(employeeContribution) = COUNT(*) THEN SUM(employeeContribution) END AS employeeContribution,
    CASE WHEN COUNT(employerContribution) = COUNT(*) THEN SUM(employerContribution) END AS employerContribution,
    COUNT(*) AS claimCount
  FROM #medicalReportClaims
  GROUP BY reportId, EmployeeCode, DisplayName, CompanyCode, CompanyCCY, serviceDescription
  ORDER BY CompanyCode, DisplayName, EmployeeCode, serviceDescription, reportId;
END;

DROP TABLE #medicalReportClaims;
