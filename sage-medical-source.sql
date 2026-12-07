SET NOCOUNT ON;

SELECT e.CompanyID AS companyId, e.EmployeeCode AS employeeCode, p.DisplayName AS employeeName,
       p.GenEntityID AS personId, c.CompanyCCY AS currency
FROM Employee.Employee e
JOIN Entity.GenEntity p ON p.GenEntityID = e.GenEntityID
JOIN Company.Company c ON c.CompanyID = e.CompanyID
WHERE e.EmployeeID = @employeeId;

SELECT DISTINCT p.GenEntityID AS id, p.DisplayName AS name
FROM Employee.Employee e
JOIN Entity.GenEntity p ON p.GenEntityID = e.GenEntityID OR EXISTS (
    SELECT 1 FROM Entity.GenEntityRel r
    WHERE r.ParentGenEntityID = e.GenEntityID AND r.ChildGenEntityID = p.GenEntityID AND r.Beneficiary = 1
)
WHERE e.EmployeeID = @employeeId
ORDER BY p.DisplayName;

SELECT c.ClaimID AS id, c.ReceiptNumber AS receipt, h.DateSubmitted AS submittedAt, CONVERT(char(10), h.DateSubmitted, 23) AS date,
       f.serviceId, COALESCE(s.Description, 'Unspecified') AS service,
       TRY_CONVERT(bigint, ROUND(f.bill * 100, 0)) AS billCents,
       f.name1, f.name2, f.name3, f.name4, f.name5,
       CAST(CASE WHEN h.PayslipID IS NOT NULL AND h.PayslipLineID IS NOT NULL THEN 1 ELSE 0 END AS bit) AS payrollLinked
INTO #claims
FROM Workflow.ClaimHeader h
JOIN Workflow.ClaimType t ON t.ClaimTypeID = h.ClaimTypeID
JOIN Workflow.Claim c ON c.ClaimHeaderID = h.ClaimHeaderID
LEFT JOIN Workflow.GroupedClaim g ON g.GroupedClaimID = h.GroupedClaimID
JOIN Workflow.Process w ON w.ProcessID = COALESCE(h.ProcessID, g.ProcessID)
JOIN Employee.Employee e ON e.EmployeeID = w.ApplicantEmployeeID AND e.CompanyID = t.CompanyID
OUTER APPLY (
    SELECT MAX(CASE WHEN d.LookupDefinitionID IS NOT NULL AND TRIM(d.FieldAlias) LIKE 'Type of Service%'
                    THEN TRY_CONVERT(int, v.Value) END) AS serviceId,
           MAX(CASE WHEN TRIM(d.FieldAlias) = 'Total Medical Bill'
                    THEN COALESCE(TRY_CONVERT(decimal(18,4), v.Value), v.CalculatedValue) END) AS bill,
           MAX(CASE WHEN TRIM(d.FieldAlias) = 'Name of Beneficiary 1' AND LOWER(TRIM(v.Value)) NOT IN ('', 'null', 'undefined') THEN TRIM(v.Value) END) AS name1,
           MAX(CASE WHEN TRIM(d.FieldAlias) = 'Name of Beneficiary 2' AND LOWER(TRIM(v.Value)) NOT IN ('', 'null', 'undefined') THEN TRIM(v.Value) END) AS name2,
           MAX(CASE WHEN TRIM(d.FieldAlias) = 'Name of Beneficiary 3' AND LOWER(TRIM(v.Value)) NOT IN ('', 'null', 'undefined') THEN TRIM(v.Value) END) AS name3,
           MAX(CASE WHEN TRIM(d.FieldAlias) = 'Name of Beneficiary 4' AND LOWER(TRIM(v.Value)) NOT IN ('', 'null', 'undefined') THEN TRIM(v.Value) END) AS name4,
           MAX(CASE WHEN TRIM(d.FieldAlias) = 'Name of Beneficiary 5' AND LOWER(TRIM(v.Value)) NOT IN ('', 'null', 'undefined') THEN TRIM(v.Value) END) AS name5
    FROM Workflow.ClaimCustomValue v
    JOIN Workflow.ClaimUnitInputDisplay d ON d.ClaimUnitInputDisplayID = v.ClaimUnitInputDisplayID
    WHERE v.ClaimID = c.ClaimID AND d.ClaimTypeID = t.ClaimTypeID
) f
LEFT JOIN dbo.LookupItem s ON s.LookupItemID = f.serviceId
WHERE t.Code = 'MED001' AND w.ApplicantEmployeeID = @employeeId
  AND h.DateSubmitted >= DATEFROMPARTS(@year, 1, 1)
  AND h.DateSubmitted < DATEFROMPARTS(@year + 1, 1, 1);

SELECT * FROM #claims ORDER BY submittedAt, id;

SELECT a.ClaimID AS claimId, a.BeneficiaryID AS beneficiaryId, p.DisplayName AS beneficiary,
       a.AmountCents AS amountCents, d.AmountCents AS reviewedCents, d.CalculationKey AS reviewedKey
FROM MedicalClaims.Allocation a
JOIN #claims c ON c.id = a.ClaimID
JOIN Entity.GenEntity p ON p.GenEntityID = a.BeneficiaryID
LEFT JOIN MedicalClaims.Deduction d ON d.ClaimID = a.ClaimID AND d.BeneficiaryID = a.BeneficiaryID
ORDER BY a.BeneficiaryID;

SELECT r.ServiceID AS serviceId, s.Description AS service, CONVERT(char(10), r.EffectiveDate, 23) AS effectiveDate,
       r.Scope AS scope, r.LimitCents AS limitCents, r.EmployeeShareBps AS employeeShareBps
FROM MedicalClaims.ServiceRule r
JOIN Employee.Employee e ON e.CompanyID = r.CompanyID AND e.EmployeeID = @employeeId
JOIN dbo.LookupItem s ON s.LookupItemID = r.ServiceID
ORDER BY r.EffectiveDate DESC, r.ServiceID;

SELECT DISTINCT s.LookupItemID AS id, s.Description AS name
FROM Employee.Employee e
JOIN Workflow.ClaimType t ON t.CompanyID = e.CompanyID AND t.Code = 'MED001'
JOIN Workflow.ClaimUnitInputDisplay d ON d.ClaimTypeID = t.ClaimTypeID
JOIN dbo.LookupItem s ON s.LookupDefinitionID = d.LookupDefinitionID
WHERE e.EmployeeID = @employeeId AND TRIM(d.FieldAlias) LIKE 'Type of Service%'
ORDER BY s.Description;

DROP TABLE #claims;
