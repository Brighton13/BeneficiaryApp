# Sage Beneficiary Picker

An independently deployable React dialog served by a small Express server. Sage opens it in an iframe while creating a custom claim line; selected beneficiary names are sent back to the existing claim form with `postMessage`.

## Local development

Requirements: Node.js 18 or newer.

```powershell
npm install
$env:SAGE_SQL_SERVER = 'MUPUMA-7\MSSQLSERVER2'
$env:SAGE_SQL_DATABASE = 'NPAHRM'
npm run dev
```

The Vite app is available at `http://localhost:5173/beneficiary-app/`. For a standalone preview, pass an employee ID, for example `?employeeId=779`. The Windows account running Node must have read access to the required database tables. No SQL password or employee-ID allowlist is stored by the app.

## Sage deployment

Build with `npm run build`, then run `npm start` with the SQL environment variables and `PORT` set to the assigned Node port. Route `/beneficiary-app/` and `/api/beneficiaries/` from the Sage site to this Node server so the iframe and Sage share an origin. Configure `window.BENEFICIARY_APP_URL` before the Sage Angular app starts if the app is mounted at a different URL; the current workspace development URL is `http://MUPUMA-7:5173/beneficiary-app/`.

The Sage medical claim modal loads beneficiaries directly into its existing beneficiary dropdown fields. Selection remains inside the Sage claim screen; no separate beneficiary modal is opened.

## Medical claims reporting

Run `npm run build` and `npm start` with the existing SQL connection settings.
Open `/beneficiary-app/medical-claims` on the app server. In a same-origin
deployment, route that page and its `/api` subpath to the Node server.
The production page prompts for the reporting credentials. For local
dashboard testing, use the Node server URL after building.

Set `MEDICAL_CLAIMS_REPORT_USER` and `MEDICAL_CLAIMS_REPORT_PASSWORD` in the
Node service environment. Access is disabled until both are set. Use a
strong dedicated password, HTTPS on the public-facing route, and a SQL
service identity with SELECT access to the report tables. The reporting
credential grants access across all companies in the connected database.
Supply it only to users authorized to review that scope.

Select Month and a date within it, or Year and a calendar year, then click Load.
The report uses payslip-linked
MED001 claim lines and groups them by employee and configured medical service.
Usage is the lower of the bill and the stored claim entitlement. Excess is
the positive difference between the bill and the entitlement, summed per claim.
Employee and employer contributions are shown using the stored Sage values.
When per-claim entitlements vary, see the individual amounts in the transactions.
Reconcile excess amounts against Payroll loan postings before using them for
deductions. The report never posts loans.
Summary and transaction CSVs open in Excel.

## Available beneficiary data

The Node query selects active `GenEntityRel` beneficiary links directly by `ParentGenEntityID`, then joins both parent and beneficiary entities. It returns parent name, beneficiary name, entity code, relationship type ID, emergency-contact flag, status, email, and phone numbers. The provided schema does not identify a beneficiary percentage column or a relationship-type description table, so those details are not included yet. The parent entity ID is checked against a server-side allowlist; replace that development guard with authenticated Sage identity and entity-level authorization before deployment.

## Medical Claims inside Sage

The **Medical Claims** menu is available in Self Service and People Online. Its
Angular pages use the Sage session. The existing beneficiary picker and
standalone medical claims report keep their existing routes.

1. Apply `sage-medical-schema.sql` to the Sage database with SQLCMD or SSMS. Give
   the service identity SELECT access to the source tables and SELECT, INSERT,
   UPDATE and DELETE access to the three extension tables as required by their
   operations.
2. The Sage IIS application serves `SageMedicalClaims.ashx` and forwards
   requests to the existing Node service on loopback. Set
   `SageMedicalClaimsService` in `Web.config` if Node uses a different port.
   The browser must use the same hostname that owns the Sage session cookie.
   For deployments outside the local Sage environment, set
   `SAGE_MEDICAL_SAGE_API` to the trusted Sage API base URL and
   `SAGE_MEDICAL_ORIGIN` to the browser-facing origin without a trailing slash.
   Multiple trusted origins can be comma-separated. Restart Node after deploying.
3. Verify with a Self Service account and a People Online account. The service
   checks Sage's employee access list on every request, and requires Sage's
   People Online role to change company rules, allocate claims and review
   deductions. Confirm access with the intended company and employee scopes.

Enter effective-dated service rules for each company. The selected employee
determines the company. Limits reset each calendar year, based on claim
submission date. A rule version carries forward amounts already used within
that year. A blank limit means unlimited entitlement. The employee share
applies to excess, with the remainder assigned to the employer.

Claims appear from Sage as soon as their submission date is recorded.
A unique beneficiary name on a single-beneficiary claim is matched automatically. Reviewers allocate bills with multiple or unmatched beneficiaries. The claim uses
entitlement when linked to a payslip in Sage. Claims use entitlement in
submission order, with claim ID breaking timestamp ties. Multiple beneficiaries
on the same claim use a shared cap in beneficiary ID order. An unresolved
earlier payroll-linked claim blocks later calculations for that service.
An edited calculation requires the affected deductions to be reviewed again.

The Payroll deductions view exports reviewed lines for the selected employee
and year, one per claim and beneficiary. Use the claim ID and beneficiary ID
together to reconcile rows before importing or processing them in payroll.
Direct posting creates one recurring Sage loan per selected approved recovery. It
uses the employee's open, unlocked pay run and a free configured Medical Scheme
Advance deduction line. The payroll reference prevents duplicate loans, and
MedicalClaims.PayrollPosting records the verified Sage username and the loan
details. Payslip calculation and finalization stay in Sage Payroll.

Posting is available in NPAHRM_MedicalLoanTest. Production defaults to NPAHRM;
set SAGE_MEDICAL_PAYROLL_PRODUCTION_DATABASE to override the exact database name.
Live posting requires an active Sage account with People Online HR and a
province role, an ESS role, and Sage access to the employee. The service SQL
identity needs read access to the required Security role tables. Apply the schema update, grant the service SQL identity narrowly
scoped payroll access (including INSERT on Payroll.PayslipSavingLoanDef and
MedicalClaims.PayrollPosting), then restart Node. The UI explicitly labels the
live payroll confirmation.

## Leave Notification Settings (LNS)

Sage HR users can open **LNS** to manage the settings for their own company.
Configure the Node service with `SAGE_LEAVE_SMTP_HOST`, `SAGE_LEAVE_SMTP_FROM`
and, where necessary, `SAGE_LEAVE_SMTP_PORT` (defaults to 587) plus
`SAGE_LEAVE_SMTP_USER` and `SAGE_LEAVE_SMTP_PASSWORD`. Port 465 uses implicit
TLS. Other ports require STARTTLS. Restart the service after configuring SMTP,
then enable delivery per company in LNS.

Apply `leave-notifications-schema.sql` to the connected Sage database. The
service needs read access to the listed Sage workflow, employee, leave and
security tables, and write access to the LeaveNotifications extension tables.
The worker checks for newly finalized leave approvals every minute. Earlier
approvals and leave cancellations are outside the notification workflow
scope. Each recipient gets a separate PDF email. Pending deliveries stop when
notifications are disabled. Ambiguous SMTP outcomes are held in `review`
status so the service does not automatically resend a message the relay may
already have accepted.
