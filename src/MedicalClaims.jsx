import React, { useEffect, useRef, useState } from 'react';
import './medical-claims.css';

const summaryFields = [
  ['employeeCode', 'Employee code'], ['employeeName', 'Employee'], ['company', 'Company'],
  ['claimType', 'Service type'], ['reportMonth', 'Submission month'], ['currency', 'Currency'],
  ['threshold', 'Entitlement per claim'], ['claimed', 'Total billed'], ['used', 'Applied to entitlement'],
  ['excess', 'Above entitlement'], ['employeeContribution', 'Employee contribution'],
  ['employerContribution', 'Employer contribution'],
  ['claimCount', 'Claim count']
];
const detailFields = [
  ['reference', 'Claim reference'], ['submissionDate', 'Submitted'], ['claimed', 'Total billed'],
  ['threshold', 'Entitlement'], ['used', 'Applied to entitlement'], ['excess', 'Above entitlement'],
  ['employeeContribution', 'Employee contribution'], ['employerContribution', 'Employer contribution']
];
const money = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const format = value => value == null ? '—' : money.format(value);
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Johannesburg' }).format(new Date());

async function loadReport(cycleDate, period, signal, row) {
  const params = new URLSearchParams({ cycleDate, period });
  if (row) params.set('row', row);
  const response = await fetch('/beneficiary-app/medical-claims/api?' + params, { signal });
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw new Error('The medical claims service did not return report data. Check that the app server is running the current dashboard build.');
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || 'The report could not be loaded.');
  if (!Array.isArray(body)) throw new Error('The medical claims service returned an invalid report.');
  return body;
}

function downloadCsv(name, fields, rows) {
  const cell = value => {
    let text = typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value ?? '');
    if (typeof value === 'string' && /^[\s\uFEFF]*[=+\-@\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const lines = [fields.map(([, label]) => cell(label)).join(',')];
  for (const row of rows) lines.push(fields.map(([key]) => cell(row[key])).join(','));
  const url = URL.createObjectURL(new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function useReport(cycleDate, period, row, retry) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    loadReport(cycleDate, period, controller.signal, row).then(
      rows => { if (!controller.signal.aborted) setResult({ cycleDate, period, retry, rows }); },
      error => { if (!controller.signal.aborted) setResult({ cycleDate, period, retry, error: error.message }); }
    );
    return () => controller.abort();
  }, [cycleDate, period, row, retry]);
  return result?.cycleDate === cycleDate && result.period === period && result.retry === retry ? result : null;
}

function Transactions({ row, cycleDate, period, exportPeriod, reportFields, close }) {
  const [retry, setRetry] = useState(0);
  const heading = useRef(null);
  const result = useReport(cycleDate, period, row.id, retry);
  const rows = result?.rows ?? [];
  useEffect(() => { heading.current.focus(); }, []);

  return <section className="mc-panel mc-detail" aria-labelledby="medical-transactions">
    <div className="mc-panel-heading">
      <div><h2 id="medical-transactions" ref={heading} tabIndex={-1}>Claim transactions</h2><p>{row.employeeName} · {row.claimType} · {row.currency}</p></div>
      <div className="mc-actions">
        <button disabled={!rows.length} onClick={() => downloadCsv('medical-claim-transactions-' + exportPeriod,
          [...reportFields.slice(0, 6), ...detailFields], rows.map(claim => ({ ...row, ...claim })))}>Export transactions</button>
        <button onClick={close}>Close</button>
      </div>
    </div>
    {!result && <p role="status">Loading transactions…</p>}
    {result?.error && <p role="alert">{result.error} <button onClick={() => setRetry(retry + 1)}>Retry</button></p>}
    {result?.rows && !rows.length && <p role="status">No claim transactions for this row.</p>}
    {rows.length > 0 && <div className="mc-scroll"><table>
      <thead><tr>{detailFields.map(([key, label]) => <th scope="col" key={key}>{label}</th>)}</tr></thead>
      <tbody>{rows.map(claim => <tr key={claim.id}>
        <td>{claim.reference}</td><td>{claim.submissionDate}</td>
        {detailFields.slice(2).map(([key]) => <td key={key} className="mc-number">{format(claim[key])}</td>)}
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

function Filter({ label, value, onChange, options }) {
  return <label>{label}<select value={value} onChange={event => onChange(event.target.value)}>
    <option value="">All</option>
    {options.map(option => <option key={option}>{option}</option>)}
  </select></label>;
}

export default function MedicalClaims() {
  const [cycleDate, setCycleDate] = useState(today);
  const [draftDate, setDraftDate] = useState(cycleDate);
  const [period, setPeriod] = useState('month');
  const [draftPeriod, setDraftPeriod] = useState(period);
  const [draftYear, setDraftYear] = useState(cycleDate.slice(0, 4));
  const [search, setSearch] = useState('');
  const [company, setCompany] = useState('');
  const [claimType, setClaimType] = useState('');
  const [excessOnly, setExcessOnly] = useState(false);
  const [selected, setSelected] = useState(null);
  const [retry, setRetry] = useState(0);
  const result = useReport(cycleDate, period, null, retry);
  const exportPeriod = period === 'year' ? cycleDate.slice(0, 4) : cycleDate;
  const reportFields = period === 'year'
    ? summaryFields.map(field => field[0] === 'reportMonth' ? ['reportYear', 'Submission year'] : field)
    : summaryFields;
  const rows = result?.rows ?? [];
  const options = field => [...new Set(rows.map(row => row[field]))].sort();
  const term = search.trim().toLowerCase();
  const filtered = rows.filter(row =>
    (!company || row.company === company) &&
    (!claimType || row.claimType === claimType) &&
    (!excessOnly || row.excess > 0) &&
    (!term || (row.employeeCode + ' ' + row.employeeName).toLowerCase().includes(term))
  );
  const activeRow = filtered.find(row => row.id === selected);

  return <main className="mc-shell">
    <header className="mc-header">
      <div><p className="mc-brand">Sage People / Payroll reporting</p><h1>Medical claims</h1>
        <p>Track benefit usage and amounts above entitlement by medical service.</p></div>
      <button className="mc-primary" disabled={!filtered.length}
        onClick={() => downloadCsv('medical-claims-summary-' + exportPeriod, reportFields, filtered)}>Export summary CSV</button>
    </header>
    <section className="mc-panel" aria-label="Report filters">
      <div className="mc-filters">
        <form onSubmit={event => {
          event.preventDefault();
          setSelected(null);
          setCompany('');
          setClaimType('');
          setPeriod(draftPeriod);
          setCycleDate(draftPeriod === 'year' ? Number(draftYear) + '-01-01' : draftDate);
          setRetry(retry + 1);
        }}>
          <label>Report period<select value={draftPeriod} onChange={event => setDraftPeriod(event.target.value)}>
            <option value="month">Month</option>
            <option value="year">Year</option>
          </select></label>
          {draftPeriod === 'year'
            ? <label>Year<input required type="number" min="1753" max="9998" step="1" value={draftYear}
              onChange={event => setDraftYear(event.target.value)} /></label>
            : <label>Month includes<input required type="date" min="1753-01-01" max="9999-11-30" value={draftDate}
              onChange={event => setDraftDate(event.target.value)} /></label>}
          <button>Load</button>
        </form>
        <label>Employee<input type="search" placeholder="Name or employee code" value={search}
          onChange={event => setSearch(event.target.value)} /></label>
        <Filter label="Company" value={company} onChange={setCompany} options={options('company')} />
        <Filter label="Service type" value={claimType} onChange={setClaimType} options={options('claimType')} />
        <label className="mc-checkbox"><input type="checkbox" checked={excessOnly}
          onChange={event => setExcessOnly(event.target.checked)} /> Above entitlement only</label>
      </div>
    </section>
    <section className="mc-panel" aria-labelledby="medical-usage">
      <div className="mc-panel-heading">
        <div><h2 id="medical-usage">Benefit usage</h2>
          <p>Includes payslip-linked claims submitted in {cycleDate.slice(0, period === 'year' ? 4 : 7)}. Amounts above entitlement are calculated per claim. Verify loan postings in Payroll.</p></div>
        {result?.rows && <span role="status">{filtered.length} of {rows.length} rows</span>}
      </div>
      {!result && <p role="status">Loading medical claims…</p>}
      {result?.error && <p role="alert">{result.error} <button onClick={() => setRetry(retry + 1)}>Retry</button></p>}
      {result?.rows && !filtered.length && <p role="status">{rows.length ? 'No rows match these filters.' : 'No payslip-linked medical claims were submitted in the selected ' + period + '.'}</p>}
      {filtered.length > 0 && <div className="mc-scroll"><table>
        <thead><tr>{['Employee', 'Service type', 'Currency', 'Entitlement per claim',
          'Total billed', 'Applied to entitlement', 'Above entitlement', 'Employee contribution', 'Employer contribution', 'Transactions']
          .map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{filtered.map(row => <tr key={row.id}>
          <td><strong>{row.employeeName}</strong><small>{row.employeeCode} · {row.company}</small></td>
          <td>{row.claimType}</td><td>{row.currency}</td>
          {summaryFields.slice(6, -1).map(([key]) =>
            <td key={key} className={'mc-number' + (key === 'excess' && row[key] > 0 ? ' mc-excess' : '')}>{format(row[key])}</td>)}
          <td><button disabled={!row.claimCount} aria-expanded={activeRow?.id === row.id}
            aria-label={'View claims for ' + row.employeeCode + ', ' + row.claimType}
            onClick={() => setSelected(activeRow?.id === row.id ? null : row.id)}>{row.claimCount} claims</button></td>
        </tr>)}</tbody>
      </table></div>}
    </section>
    {activeRow && <Transactions key={activeRow.id} row={activeRow} cycleDate={cycleDate} period={period}
      exportPeriod={exportPeriod} reportFields={reportFields} close={() => setSelected(null)} />}
  </main>;
}
