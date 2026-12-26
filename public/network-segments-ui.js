const endpoint = '/api/v1/network/segments';
const icons = ['network', 'server', 'computer', 'console', 'iot', 'guest', 'shield'];
function validate(value) {
 if (!value || !Number.isSafeInteger(value.revision) || value.revision < 0 || value.identityScope !== 'observed-address-only' || value.config?.version !== 1 || !Array.isArray(value.config.segments) || value.config.segments.length > 64) throw Error('Invalid segment response');
 const ids = new Set(); let total = 0;
 for (const s of value.config.segments) {
  if (!s || typeof s.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(s.id) || ids.has(s.id) || typeof s.name !== 'string' || s.name.length > 64 || !Array.isArray(s.cidrs) || !s.cidrs.length || s.cidrs.length > 16 || s.cidrs.some(c => typeof c !== 'string' || c.length > 49) || !/^#[0-9a-f]{6}$/.test(s.color) || !icons.includes(s.icon) || !Number.isInteger(s.priority) || Math.abs(s.priority) > 1000 || s.vlanId !== null && (!Number.isInteger(s.vlanId) || s.vlanId < 1 || s.vlanId > 4094)) throw Error('Invalid segment response');
  ids.add(s.id); total += s.cidrs.length;
 }
 if (total > 256 || new TextEncoder().encode(JSON.stringify(value.config)).length > 32768) throw Error('Invalid segment response');
 return value;
}
export function initNetworkSegments() {
 const $ = id => document.getElementById(id), panel = $('network-segments'), form = $('network-segment-form'), status = $('network-segment-status'), list = $('network-segment-list');
 let enabled = false, loaded = null, editing = null, pending = false;
 const field = name => form.elements.namedItem(name);
 function state() {
  for (const input of panel.querySelectorAll('input,textarea,select,button')) input.disabled = pending || !enabled || !loaded;
  $('network-segment-reload').disabled = pending || !enabled;
  $('network-segment-delete').disabled = pending || !enabled || !loaded || !editing || !$('network-segment-confirm').checked;
 }
 function reset(segment = null) {
  editing = segment?.id ?? null; form.reset();
  for (const key of ['id', 'name', 'color', 'icon', 'priority']) if (segment) field(key).value = segment[key];
  field('cidrs').value = segment?.cidrs.join('\n') ?? ''; field('vlanId').value = segment?.vlanId ?? '';
  field('id').readOnly = Boolean(editing); $('network-segment-confirm').checked = false; state();
 }
 function render() {
  list.replaceChildren();
  for (const segment of loaded.config.segments) {
   const item = document.createElement('li'), name = document.createElement('strong'), detail = document.createElement('p'), edit = document.createElement('button');
   item.style.borderLeftColor = segment.color; name.textContent = segment.name;
   detail.textContent = segment.id + ' · ' + segment.icon + ' · VLAN ' + (segment.vlanId ?? 'unspecified') + ' · priority ' + segment.priority + ' · ' + segment.cidrs.join(', ');
   edit.type = 'button'; edit.textContent = 'Edit ' + segment.id; edit.addEventListener('click', () => { reset(segment); status.textContent = 'Editing ' + segment.id + '. Changes apply only after Save.'; });
   item.append(name, detail, edit); list.append(item);
  }
  if (!loaded.config.segments.length) { const item = document.createElement('li'); item.textContent = 'No segments configured. Observed sources remain Unassigned.'; list.append(item); }
 }
 async function request(method, body, id) {
  if (pending || !enabled) return;
  pending = true; state(); status.textContent = method === 'GET' ? 'Loading segments…' : 'Saving segments…';
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 6000);
  try {
   const response = await fetch(endpoint + (id ? '/' + encodeURIComponent(id) : ''), { method, credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
    headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
   if (response.status === 401) throw Error('Session expired. Sign in again; edits are retained.');
   const result = await response.json();
   if (!response.ok) throw Error(response.status === 409 ? 'Another editor changed these segments. Your edits are retained; Reload discards them and loads the current revision.' : response.status === 503 ? 'Segments could not be saved or loaded. Edits are retained; Reload to check the committed revision.' : result.error || 'Segment request failed');
   loaded = validate(result); render(); reset(); status.textContent = 'Revision ' + loaded.revision + ' · ' + loaded.config.segments.length + '/64 segments. Live queries keep their prepared configuration revision; historical segment scope is not stored.';
  } catch (error) { status.textContent = error.name === 'AbortError' ? 'Request timed out. Its commit status is unknown; edits are retained. Reload before retrying.' : error.message; }
  finally { clearTimeout(timer); pending = false; state(); }
 }
 panel.addEventListener('toggle', () => { if (panel.open && enabled && !loaded && !pending) request('GET'); });
 $('network-segment-reload').addEventListener('click', () => request('GET'));
 $('network-segment-new').addEventListener('click', () => { reset(); status.textContent = 'New segment. Enter a stable ID and one CIDR per line.'; });
 $('network-segment-confirm').addEventListener('change', state);
 $('network-segment-delete').addEventListener('click', () => { if (editing && $('network-segment-confirm').checked) request('DELETE', { revision: loaded.revision }, editing); });
 form.addEventListener('submit', event => {
  event.preventDefault(); if (!loaded || pending || !form.reportValidity()) return;
  const segment = { id: field('id').value, name: field('name').value, cidrs: field('cidrs').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean),
   vlanId: field('vlanId').value === '' ? null : Number(field('vlanId').value), color: field('color').value, icon: field('icon').value, priority: Number(field('priority').value) };
  if (editing) { delete segment.id; request('PATCH', { revision: loaded.revision, patch: segment }, editing); }
  else request('POST', { revision: loaded.revision, segment });
 });
 state();
 return capability => { enabled = capability === true; panel.hidden = !enabled; state(); };
}
