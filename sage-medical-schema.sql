IF SCHEMA_ID('MedicalClaims') IS NULL EXEC('CREATE SCHEMA MedicalClaims');
GO

IF OBJECT_ID('MedicalClaims.ServiceRule', 'U') IS NULL
CREATE TABLE MedicalClaims.ServiceRule (
    CompanyID int NOT NULL,
    ServiceID int NOT NULL,
    EffectiveDate date NOT NULL,
    Scope varchar(11) NOT NULL CHECK (Scope IN ('employee', 'beneficiary')),
    LimitCents bigint NULL CHECK (LimitCents >= 0),
    EmployeeShareBps int NOT NULL CHECK (EmployeeShareBps BETWEEN 0 AND 10000),
    PRIMARY KEY (CompanyID, ServiceID, EffectiveDate)
);

IF OBJECT_ID('MedicalClaims.Allocation', 'U') IS NULL
CREATE TABLE MedicalClaims.Allocation (
    ClaimID int NOT NULL,
    BeneficiaryID int NOT NULL,
    AmountCents bigint NOT NULL CHECK (AmountCents > 0),
    PRIMARY KEY (ClaimID, BeneficiaryID)
);

IF OBJECT_ID('MedicalClaims.Deduction', 'U') IS NULL
CREATE TABLE MedicalClaims.Deduction (
    ClaimID int NOT NULL,
    BeneficiaryID int NOT NULL,
    CalculatedCents bigint NOT NULL,
    AmountCents bigint NOT NULL,
    CalculationKey varchar(128) NOT NULL,
    ReviewedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
    PRIMARY KEY (ClaimID, BeneficiaryID),
    CHECK (AmountCents >= 0 AND AmountCents <= CalculatedCents),
    FOREIGN KEY (ClaimID, BeneficiaryID) REFERENCES MedicalClaims.Allocation (ClaimID, BeneficiaryID)
);
