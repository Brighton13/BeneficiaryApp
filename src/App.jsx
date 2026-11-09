import { useEffect, useState } from 'react';

const parentOrigin = (() => {
  try {
    return document.referrer ? new URL(document.referrer).origin : window.location.origin;
  } catch {
    return window.location.origin;
  }
})();

const initialParentEntityId = new URLSearchParams(window.location.search).get('parentGenEntityID')
  || new URLSearchParams(window.location.search).get('employeeId');
const integrationToken = new URLSearchParams(window.location.search).get('token');
const isEmbedded = window.parent !== window;

function beneficiaryName(beneficiary) {
  return beneficiary.displayName || [beneficiary.firstName, beneficiary.lastName].filter(Boolean).join(' ') || 'Unnamed beneficiary';
}

export default function App() {
  const [parentEntityId, setParentEntityId] = useState(isEmbedded ? '' : initialParentEntityId || '');
  const [parentName, setParentName] = useState('');
  const [beneficiaries, setBeneficiaries] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    function receiveMessage(event) {
      if (event.origin !== parentOrigin || event.source !== window.parent || !event.data)
        return;

      if (event.data.type === 'beneficiary-picker-init' && event.data.token === integrationToken)
        setParentEntityId('current');
    }

    window.addEventListener('message', receiveMessage);
    if (window.parent !== window)
      window.parent.postMessage({ type: 'beneficiary-picker-ready', token: integrationToken }, parentOrigin);

    return () => window.removeEventListener('message', receiveMessage);
  }, []);

  useEffect(() => {
    if (!parentEntityId)
      return;

    const controller = new AbortController();
    setLoading(true);
    setError('');
    setSelectedIds([]);

    const endpoint = parentEntityId === 'current'
      ? '/api/beneficiaries/current'
      : `/api/beneficiaries/${encodeURIComponent(parentEntityId)}`;

    fetch(endpoint, {
      credentials: 'include',
      signal: controller.signal
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok)
          throw new Error(data.message || 'Unable to load beneficiaries.');
        return data;
      })
      .then((data) => {
        const rows = Array.isArray(data) ? data : [];
        setBeneficiaries(rows);
        setParentName(rows.length ? rows[0].parentDisplayName || '' : '');
      })
      .catch((requestError) => {
        if (requestError.name !== 'AbortError') {
          setBeneficiaries([]);
          setParentName('');
          setError(requestError.message || 'Unable to load beneficiaries.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted)
          setLoading(false);
      });

    return () => controller.abort();
  }, [parentEntityId]);

  const filteredBeneficiaries = beneficiaries.filter((beneficiary) => {
    const query = search.trim().toLowerCase();
    return !query || [beneficiary.displayName, beneficiary.firstName, beneficiary.lastName, beneficiary.entityCode, beneficiary.genEntityID]
      .some((value) => String(value ?? '').toLowerCase().includes(query));
  });

  function toggleSelection(beneficiary) {
    const id = beneficiary.genEntityID;
    setSelectedIds((current) => current.includes(id)
      ? current.filter((selectedId) => selectedId !== id)
      : [...current, id]);
  }

  function finishSelection() {
    if (window.parent === window)
      return;

    const selected = beneficiaries.filter((beneficiary) => selectedIds.includes(beneficiary.genEntityID));
    window.parent.postMessage({
      type: 'beneficiaries-selected',
      token: integrationToken,
      beneficiaries: selected
    }, parentOrigin);
  }

  return (
    <main className="picker-shell">
      <header className="picker-header">
        <div>
          <p className="eyebrow">CLAIM DETAILS</p>
          <h1>Beneficiaries</h1>
          {parentName && <p className="parent-name">For {parentName}</p>}
        </div>
        <span className="record-count">{loading ? 'Loading' : `${beneficiaries.length} registered`}</span>
      </header>

      <section className="picker-content" aria-busy={loading}>
        <div className="toolbar">
          <label className="search-field">
            <span className="search-icon" aria-hidden="true">⌕</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Find by name, code, or ID"
              aria-label="Search beneficiaries"
              disabled={loading || beneficiaries.length === 0}
            />
          </label>
          <span className="selection-count">{selectedIds.length} selected</span>
        </div>

        {loading && <p className="status-message">Loading registered beneficiaries…</p>}
        {!loading && error && <p className="status-message error-message" role="alert">{error}</p>}
        {!loading && !error && beneficiaries.length === 0 && (
          <div className="empty-state">
            <span className="empty-mark" aria-hidden="true">—</span>
            <h2>No beneficiaries registered</h2>
            <p>You can continue and enter beneficiary details on the claim line.</p>
          </div>
        )}
        {!loading && !error && beneficiaries.length > 0 && filteredBeneficiaries.length === 0 && (
          <p className="status-message">No beneficiaries match that search.</p>
        )}

        <div className="beneficiary-list">
          {filteredBeneficiaries.map((beneficiary) => {
            const selected = selectedIds.includes(beneficiary.genEntityID);
            return (
              <label className={`beneficiary-row${selected ? ' is-selected' : ''}`} key={beneficiary.genEntityID}>
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={() => toggleSelection(beneficiary)}
                  aria-label={`Select ${beneficiaryName(beneficiary)}`}
                />
                <span className="selection-box" aria-hidden="true">{selected ? '✓' : ''}</span>
                <span className="beneficiary-main">
                  <strong>{beneficiaryName(beneficiary)}</strong>
                  <span>{[beneficiary.firstName, beneficiary.lastName].filter(Boolean).join(' ') || 'Name not provided'}</span>
                </span>
                <span className="beneficiary-meta">
                  <span>ENTITY CODE</span>
                  <strong>{beneficiary.entityCode || '—'} · ID {beneficiary.genEntityID ?? '—'}</strong>
                </span>
                <span className="beneficiary-meta">
                  <span>RELATIONSHIP TYPE ID</span>
                  <strong>{beneficiary.relationshipTypeID ?? '—'}</strong>
                </span>
                <span className="beneficiary-meta beneficiary-contact">
                  <span>CONTACT</span>
                  <strong>{[beneficiary.emailAddress, beneficiary.cellNumber, beneficiary.homeNumber, beneficiary.workNumber].filter(Boolean).join(' · ') || '—'}</strong>
                </span>
              </label>
            );
          })}
        </div>
      </section>

      <footer className="picker-footer">
        <p>{selectedIds.length ? 'Selected names will fill matching empty claim fields.' : 'Selection is optional.'}</p>
        <div className="footer-actions">
          <button className="button-secondary" type="button" onClick={finishSelection}>Continue without selection</button>
          <button className="button-primary" type="button" onClick={finishSelection} disabled={selectedIds.length === 0}>
            Use selected <span aria-hidden="true">→</span>
          </button>
        </div>
      </footer>
    </main>
  );
}