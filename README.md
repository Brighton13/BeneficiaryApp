# Sage Beneficiary Picker

An independently deployable beneficiary preview backed by an Express API. In Sage, beneficiaries are loaded directly into dropdowns in the custom claim form; there is no separate beneficiary-selection dialog.

## Local development

Requirements: Node.js 18 or newer.

```powershell
npm install
$env:SAGE_SQL_SERVER = 'MUPUMA-7\MSSQLSERVER2'
$env:SAGE_SQL_DATABASE = 'NPAHRM'
$env:SAGE_API_BASE_URL = 'http://MUPUMA-7:9000'
$env:BENEFICIARY_ALLOWED_PARENT_ENTITY_IDS = '<approved ParentGenEntityID>'
npm run dev
```

Use the Sage hostname for `SAGE_API_BASE_URL`, matching the Angular app's `http://MUPUMA-7:9000/` base. In this installation, using the server IP instead returns HTTP 400 from Sage and causes beneficiary identity verification to fail.

The Vite preview is available at `http://localhost:5173/beneficiary-app/`; the API listens on `4179`. These are separate services by design. Set `BENEFICIARY_UI_PORT` and `BENEFICIARY_API_PORT` to change them together with the Vite proxy. Vite uses strict port binding and fails clearly if its configured port is occupied. For a standalone preview, pass an allowlisted parent entity ID, for example `?parentGenEntityID=1950`. The Windows account running Node must have read access to the required database tables. No SQL password is stored by the app. `BENEFICIARY_ALLOWED_PARENT_ENTITY_IDS` is a temporary local-testing access guard; when Sage identity verification is unavailable over the local HTTP setup, the inline claim form may request only an entity explicitly listed in this server-side allowlist. Remove the allowlist fallback and use authenticated Sage identity/entity authorization before deployment. The previous `BENEFICIARY_ALLOWED_EMPLOYEE_IDS` variable is still accepted as a fallback for existing local setups.

Credentialed CORS accepts only the exact origins listed in `SAGE_UI_ORIGINS` (comma-separated); it defaults to `http://mupuma-7`. For HTTPS or a different Sage hostname/port, configure the exact browser origin, such as `https://people.example.com`. Do not use `*` with credentials.

## Sage deployment

Build with `npm run build`, then run `npm start` with the SQL environment variables and `BENEFICIARY_API_PORT` (or `PORT`) set to the assigned Node port. The Sage claim form calls `/api/beneficiaries/current`; configure `window.BENEFICIARY_API_PORT` before the Sage Angular app starts if the API uses a different port. The Vite UI is only needed for standalone preview/testing, not for the inline claim form.

The claim dialog loads beneficiary options into beneficiary text fields and writes the selected display names to the claim custom values. If the Sage API session cannot be verified in local HTTP testing, the API only uses the requested entity ID when it is on the server-side allowlist.

## Available beneficiary data

The Node query selects active `GenEntityRel` beneficiary links directly by `ParentGenEntityID`, then joins both parent and beneficiary entities. It returns parent name, beneficiary name, entity code, relationship type ID, emergency-contact flag, status, email, and phone numbers. The provided schema does not identify a beneficiary percentage column or a relationship-type description table, so those details are not included yet. The parent entity ID is checked against a server-side allowlist; replace that development guard with authenticated Sage identity and entity-level authorization before deployment.