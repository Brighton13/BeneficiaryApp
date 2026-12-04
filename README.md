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
