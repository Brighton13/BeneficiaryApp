# Sage Beneficiary Picker

An independently deployable React dialog served by a small Express server. Sage opens it in an iframe while creating a custom claim line; selected beneficiary names are sent back to the existing claim form with `postMessage`.

## Local development

Requirements: Node.js 18 or newer.

```powershell
npm install
$env:SAGE_SQL_SERVER = 'MUPUMA-7\MSSQLSERVER2'
$env:SAGE_SQL_DATABASE = 'NPAHRM'
$env:BENEFICIARY_ALLOWED_PARENT_ENTITY_IDS = '<approved ParentGenEntityID>'
npm run dev
```

The Vite app is available at `http://localhost:5173/beneficiary-app/`; the API listens on `4179`. These are separate services by design. Set `BENEFICIARY_UI_PORT` and `BENEFICIARY_API_PORT` to change them together with the Vite proxy, and set matching `window.BENEFICIARY_UI_PORT` / `window.BENEFICIARY_API_PORT` before the Sage app starts when using non-default ports. Vite uses strict port binding and fails clearly if its configured port is occupied. For a standalone preview, pass the parent entity ID, for example `?parentGenEntityID=1950`. The Windows account running Node must have read access to the required database tables. No SQL password is stored by the app. `BENEFICIARY_ALLOWED_PARENT_ENTITY_IDS` is a temporary access guard for local testing; replace the placeholder with an approved `ParentGenEntityID`, and replace this guard with authenticated Sage identity and entity-level authorization before deployment. The previous `BENEFICIARY_ALLOWED_EMPLOYEE_IDS` variable is still accepted as a fallback for existing local setups.

Credentialed CORS accepts only the exact origins listed in `SAGE_UI_ORIGINS` (comma-separated); it defaults to `http://mupuma-7`. For HTTPS or a different Sage hostname/port, configure the exact browser origin, such as `https://people.example.com`. Do not use `*` with credentials.

## Sage deployment

Build with `npm run build`, then run `npm start` with the SQL environment variables and `BENEFICIARY_API_PORT` (or `PORT`) set to the assigned Node port. Route `/beneficiary-app/` and `/api/beneficiaries/` from the Sage site to this Node server so the iframe and Sage share an origin. Configure `window.BENEFICIARY_APP_URL` before the Sage Angular app starts if the app is mounted at a different URL; the current workspace development URL is `http://MUPUMA-7:5173/beneficiary-app/`.

The picker is launched for new custom claim lines from `claimCustomSummary.js`. It sends the current employee ID to the iframe, accepts messages only from the configured iframe origin and matching one-time dialog token, and writes selected display names to empty custom fields whose model names contain "beneficiary". Cancelling or failing to load the picker does not block claim entry.

## Available beneficiary data

The Node query selects active `GenEntityRel` beneficiary links directly by `ParentGenEntityID`, then joins both parent and beneficiary entities. It returns parent name, beneficiary name, entity code, relationship type ID, emergency-contact flag, status, email, and phone numbers. The provided schema does not identify a beneficiary percentage column or a relationship-type description table, so those details are not included yet. The parent entity ID is checked against a server-side allowlist; replace that development guard with authenticated Sage identity and entity-level authorization before deployment.