IF SCHEMA_ID('LeaveNotifications') IS NULL EXEC('CREATE SCHEMA LeaveNotifications');
GO

IF OBJECT_ID('LeaveNotifications.Settings', 'U') IS NULL
CREATE TABLE LeaveNotifications.Settings (
    CompanyID int NOT NULL PRIMARY KEY,
    EnabledAt datetime2 NULL,
    IncludeApplicant bit NOT NULL,
    Recipients nvarchar(max) NOT NULL,
    UpdatedBy varchar(32) NOT NULL,
    UpdatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME()
);

IF OBJECT_ID('LeaveNotifications.Approval', 'U') IS NULL
CREATE TABLE LeaveNotifications.Approval (
    ProcessID int NOT NULL PRIMARY KEY,
    CompanyID int NOT NULL,
    Details nvarchar(max) NOT NULL
);

IF OBJECT_ID('LeaveNotifications.Delivery', 'U') IS NULL
CREATE TABLE LeaveNotifications.Delivery (
    DeliveryID int NOT NULL IDENTITY PRIMARY KEY,
    ProcessID int NOT NULL REFERENCES LeaveNotifications.Approval(ProcessID),
    Recipient varchar(254) NOT NULL,
    Status varchar(10) NOT NULL DEFAULT 'pending'
        CHECK (Status IN ('pending','sending','sent','review','cancelled')),
    Attempts int NOT NULL DEFAULT 0,
    NextAttemptAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
    UpdatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
    UNIQUE (ProcessID, Recipient)
);
