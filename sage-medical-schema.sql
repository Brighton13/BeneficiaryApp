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

IF COL_LENGTH('MedicalClaims.ServiceRule', 'IsActive') IS NULL
ALTER TABLE MedicalClaims.ServiceRule ADD IsActive bit NOT NULL
    CONSTRAINT DF_MedicalClaims_ServiceRule_IsActive DEFAULT (1);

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


IF COL_LENGTH('MedicalClaims.Deduction', 'MonthlyCents') IS NULL
ALTER TABLE MedicalClaims.Deduction ADD MonthlyCents bigint NULL;

IF COL_LENGTH('MedicalClaims.Deduction', 'StartDate') IS NULL
ALTER TABLE MedicalClaims.Deduction ADD StartDate date NULL;
GO

IF OBJECT_ID('MedicalClaims.CK_Deduction_Instalment', 'C') IS NULL
ALTER TABLE MedicalClaims.Deduction ADD CONSTRAINT CK_Deduction_Instalment CHECK (
    (MonthlyCents IS NULL AND StartDate IS NULL) OR
    (MonthlyCents IS NOT NULL AND StartDate IS NOT NULL AND MonthlyCents > 0 AND MonthlyCents <= AmountCents)
);


IF OBJECT_ID('MedicalClaims.PayrollPosting', 'U') IS NULL
CREATE TABLE MedicalClaims.PayrollPosting (
    ClaimID int NOT NULL,
    BeneficiaryID int NOT NULL,
    EmployeeID int NOT NULL,
    LoanID int NOT NULL UNIQUE,
    Reference varchar(35) NOT NULL UNIQUE,
    RecoveryCents bigint NOT NULL,
    MonthlyCents bigint NOT NULL,
    StartDate date NOT NULL,
    PostedBy varchar(32) NOT NULL,
    PostedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
    PRIMARY KEY (ClaimID, BeneficiaryID),
    CHECK (MonthlyCents > 0 AND MonthlyCents <= RecoveryCents)
);
