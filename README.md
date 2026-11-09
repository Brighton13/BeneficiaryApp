# Sage Beneficiary Picker

An independently deployable beneficiary preview backed by an Express API. In Sage, beneficiaries are loaded directly into dropdowns in the custom claim form; there is no separate beneficiary-selection dialog.

## Local development

Requirements: Node.js 18 or newer.

```powershell
npm install
$env:SAGE_SQL_SERVER = 'MUPUMA-7\MSSQLSERVER2'
$env:SAGE_SQL_DATABASE = 'NPAHRM'
$env:SAGE_API_BASE_URL = 'http://MUPUMA-7:9000'
npm run dev
```

Use the Sage hostname for `SAGE_API_BASE_URL`, matching the Angular app's `http://MUPUMA-7:9000/` base. In this installation, using the server IP instead returns HTTP 400 from Sage and causes beneficiary identity verification to fail.

The Vite preview is available at `http://localhost:5173/beneficiary-app/`; the API listens on `4179`. These are separate services by design. Set `BENEFICIARY_UI_PORT` and `BENEFICIARY_API_PORT` to change them together with the Vite proxy. Vite uses strict port binding and fails clearly if its configured port is occupied. For a standalone numeric-ID preview, configure `BENEFICIARY_ALLOWED_PARENT_ENTITY_IDS` and pass an approved ID, for example `?parentGenEntityID=1950`; this allowlist is only used by that preview endpoint. The inline Sage claim form calls `/api/beneficiaries/current`, which resolves the entity from the authenticated Sage session and does not use the test allowlist. The Windows account running Node must have read access to the required database tables. No SQL password is stored by the app. The previous `BENEFICIARY_ALLOWED_EMPLOYEE_IDS` variable is still accepted as a fallback for the standalone preview.

Credentialed CORS accepts only the exact origins listed in `SAGE_UI_ORIGINS` (comma-separated); it defaults to `http://mupuma-7`. For HTTPS or a different Sage hostname/port, configure the exact browser origin, such as `https://people.example.com`. Do not use `*` with credentials.

## Sage deployment

Build with `npm run build`, then run `npm start` with the SQL environment variables, `SAGE_API_BASE_URL`, and `BENEFICIARY_API_PORT` (or `PORT`) set. The Sage claim form calls `/api/beneficiaries/current`; this route requires a valid Sage login, resolves that user's entity server-side, and returns matching beneficiary rows without an entity allowlist or separate claim-permission lookup. Configure `window.BENEFICIARY_API_PORT` before the Sage Angular app starts if the API uses a different port. The Vite UI is only needed for standalone preview/testing, not for the inline claim form.

The claim dialog loads beneficiary options into beneficiary text fields and writes the selected display names to the claim custom values. The employee is matched through `GenEntityRel.ChildGenEntityID`; active beneficiary entities are read from `GenEntityRel.ParentGenEntityID` where `Beneficiary = 1`.

## Available beneficiary data

The Node query selects active beneficiary links for the authenticated employee, then joins the employee and beneficiary entities. It returns employee name, beneficiary name, entity code, relationship type ID, emergency-contact flag, status, email, and phone numbers. The provided schema does not identify a beneficiary percentage column or a relationship-type description table, so those details are not included yet. The standalone numeric preview remains protected by its server-side allowlist; the inline claim form instead uses the authenticated Sage identity.