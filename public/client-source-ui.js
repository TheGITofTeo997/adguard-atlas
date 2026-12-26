const kinds = ['firewall', 'aggregator', 'shared'], count = n => Number.isSafeInteger(n) && n >= 0;
export function validateClientSource(value, client, instance) {
  if (value?.state !== 'ready' || value.client !== client || value.instance !== instance || !count(value.revision)
      || value.identityScope !== 'observed-address-per-instance' || value.deviceIdentityKnown !== false || value.hiddenDevicesKnown !== false
      || (value.sharedSourceState === 'configured-shared'
        ? !kinds.includes(value.kind) || value.source !== 'manual-declaration'
        : value.sharedSourceState !== 'unknown' || value.kind !== null || value.source !== 'unavailable')) throw TypeError('Invalid source context');
  return value;
}
export function clientSourceText(value, client, instance) {
  try { const s = validateClientSource(value, client, instance);
    return s.sharedSourceState === 'configured-shared'
      ? 'Shared source · ' + s.kind + ' · manually configured. Devices behind this address are unknown.'
      : 'Shared source / unknown. No manual declaration; an IP does not identify a permanent device.';
  } catch { return 'Shared source / unknown. Current source configuration unavailable.'; }
}
export function initClientSourceEditor() {
  const panel = document.getElementById('client-source-editor'), form = document.getElementById('client-source-form'),
    status = document.getElementById('client-source-status'), reload = document.getElementById('client-source-reload'), clear = document.getElementById('client-source-clear');
  if (!panel || !form || !status || !reload || !clear) return () => {};
  let enabled = false, selection = null, revision = null, serial = 0, controller = null, pending = false;
  const controls = () => {
    form.querySelector('button').disabled = clear.disabled = pending || revision === null || !selection;
    reload.disabled = pending || !selection;
  };
  const cancel = () => { serial++; controller?.abort(); controller = null; pending = false; };
  function fill(value) {
    const s = validateClientSource(value, selection.client, selection.instance);
    revision = s.revision; form.elements.kind.value = s.kind ?? '';
    status.textContent = clientSourceText(s, selection.client, selection.instance); controls(); return s;
  }
  function snapshot(s) {
    if (!s || s.instance !== selection.instance || !count(s.revision) || !Array.isArray(s.entries) || s.entries.length > 256
        || s.identityScope !== 'observed-address-per-instance' || s.deviceIdentityKnown !== false) throw TypeError();
    const seen = new Set();
    for (const e of s.entries) {
      if (e.instance !== selection.instance || typeof e.client !== 'string' || e.client.length > 64
          || !/^[a-f0-9:.]+$/i.test(e.client) || !kinds.includes(e.kind) || seen.has(e.client)) throw TypeError();
      seen.add(e.client);
    }
    const entry = s.entries.find(e => e.client === selection.client);
    return fill({state: 'ready', instance: s.instance, client: selection.client, revision: s.revision,
      sharedSourceState: entry ? 'configured-shared' : 'unknown', kind: entry?.kind ?? null,
      source: entry ? 'manual-declaration' : 'unavailable', identityScope: 'observed-address-per-instance',
      deviceIdentityKnown: false, hiddenDevicesKnown: false});
  }
  document.addEventListener('atlas-client-selected', e => {
    if (!enabled) return; cancel(); selection = {client: e.detail.client, instance: e.detail.instance}; revision = null;
    form.elements.client.value = selection.client; form.elements.kind.value = '';
    try { fill(e.detail.sourceAwareness); }
    catch { status.textContent = 'Shared source / unknown. Reload source configuration before editing.'; controls(); }
  });
  document.addEventListener('atlas-client-selection-changed', () => {
    cancel(); selection = null; revision = null; form.reset(); status.textContent = 'Select an observed IP before editing its source declaration.'; controls();
  });
  async function run(method, body) {
    if (!enabled || !selection || pending) return;
    cancel(); const id = serial, abort = new AbortController(); controller = abort; pending = true; controls();
    status.textContent = method === 'GET' ? 'Reloading source declaration…' : 'Saving source declaration…';
    try {
      const response = await fetch('/api/v1/network/client-sources', {method, credentials: 'same-origin', cache: 'no-store', signal: abort.signal,
        headers: {Accept: 'application/json', ...(body ? {'Content-Type': 'application/json'} : {})}, ...(body ? {body: JSON.stringify(body)} : {})});
      const data = await response.json(); if (!enabled || id !== serial) return;
      if (!response.ok) {
        revision = null; status.textContent = response.status === 409
          ? 'Source declarations changed elsewhere. Reload to discard edits and review the current revision.'
          : method === 'PUT' ? 'Save outcome is uncertain. Reload source configuration before retrying.' : 'Source configuration unavailable. History is still available.';
        return;
      }
      const s = method === 'GET' ? snapshot(data) : (snapshot(data.snapshot), fill(data.sourceAwareness));
      document.dispatchEvent(new CustomEvent('atlas-client-source-saved', {detail: s}));
      if (method === 'PUT') status.textContent += ' Declaration saved; query history is unchanged.';
    } catch { if (enabled && id === serial) { revision = null; status.textContent = method === 'PUT'
      ? 'Save outcome is unknown. Reload source configuration before retrying.' : 'Could not reload source configuration.'; } }
    finally { if (id === serial) { pending = false; controller = null; controls(); } }
  }
  reload.addEventListener('click', () => run('GET'));
  form.addEventListener('submit', e => { e.preventDefault(); if (revision !== null && selection)
    run('PUT', {revision, client: selection.client, kind: form.elements.kind.value || null}); });
  clear.addEventListener('click', () => { if (revision !== null && selection) run('PUT', {revision, client: selection.client, kind: null}); });
  panel.addEventListener('toggle', () => { if (!panel.open && pending) { cancel(); revision = null;
    status.textContent = 'Request interrupted. Reload source configuration before retrying.'; controls(); } });
  return on => { enabled = on === true; panel.hidden = !enabled;
    if (!enabled) { cancel(); selection = null; revision = null; panel.open = false; form.reset(); status.textContent = ''; } controls(); };
}
