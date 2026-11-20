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

## Available beneficiary data

The Node query selects active `GenEntityRel` beneficiary links directly by `ParentGenEntityID`, then joins both parent and beneficiary entities. It returns parent name, beneficiary name, entity code, relationship type ID, emergency-contact flag, status, email, and phone numbers. The provided schema does not identify a beneficiary percentage column or a relationship-type description table, so those details are not included yet. The parent entity ID is checked against a server-side allowlist; replace that development guard with authenticated Sage identity and entity-level authorization before deployment.