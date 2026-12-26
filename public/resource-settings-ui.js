export function initResourceSettingsUI() {
  const $ = id => document.getElementById(id);
  const form = $('resource-settings');
  const fields = [...form.querySelectorAll('[data-resource]')];
  let loaded;
  let proposal;
  let previewVersion = 0;

  async function api(path, body) {
    const response = await fetch(path, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Resource settings request failed');
    return result;
  }

  function fill(values) {
    for (const field of fields) {
      field.value = values[field.dataset.resource] / Number(field.dataset.scale || 1);
    }
  }

  function invalidate() {
    previewVersion++;
    proposal = null;
    $('resource-apply').hidden = true;
    $('resource-confirm-row').hidden = true;
    $('resource-confirm').checked = false;
    $('resource-diff').replaceChildren();
  }

  $('resource-profile').addEventListener('change', () => {
    if (loaded) fill(loaded.profiles[$('resource-profile').value]);
  });
  $('resource-reset').addEventListener('click', () => {
    if (!loaded) return;
    fill(loaded.profiles[$('resource-profile').value]);
    invalidate();
  });
  form.addEventListener('input', invalidate);
  $('resource-confirm').addEventListener('input', event => {
    // Confirmation changes only the authorization for the current preview.
    event.stopPropagation();
    $('resource-apply').disabled = !event.target.checked;
  });

  $('resource-preview').addEventListener('click', async () => {
    invalidate();
    $('resource-message').textContent = '';
    try {
      const version = previewVersion;
      const profile = $('resource-profile').value;
      const overrides = {};
      for (const field of fields) {
        if (!field.reportValidity()) return;
        const value = Number(field.value) * Number(field.dataset.scale || 1);
        if (value !== loaded.profiles[profile][field.dataset.resource]) overrides[field.dataset.resource] = value;
      }
      const preview = await api('/api/resources/preview', {
        profile, mode: $('resource-mode').value,
        pruningEnabled: $('resource-pruning').checked, overrides
      });
      if (version !== previewVersion) return;
      proposal = preview;
      for (const change of proposal.diff) {
        const row = document.createElement('li');
        const field = fields.find(input => input.dataset.resource === change.key);
        const scale = Number(field?.dataset.scale || 1);
        const labels = { profile: 'Profile', mode: 'Collection', pruningEnabled: 'Automatic retention' };
        const previous = typeof change.previous === 'number' ? change.previous / scale : String(change.previous);
        const next = typeof change.next === 'number' ? change.next / scale : String(change.next);
        row.textContent = `${field?.dataset.label || labels[change.key] || change.key} · ${previous} → ${next}`;
        $('resource-diff').append(row);
      }
      $('resource-confirm-row').hidden = !proposal.requiresPruningConfirmation;
      $('resource-apply').hidden = false;
      $('resource-apply').disabled = proposal.requiresPruningConfirmation;
      $('resource-message').textContent = 'Preview ready. Saved changes apply after restarting Atlas.';
    } catch (error) { $('resource-message').textContent = error.message; }
  });

  $('resource-apply').addEventListener('click', async event => {
    if (!proposal) return;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await api('/api/resources/apply', { ticket: proposal.ticket, confirmPruning: $('resource-confirm').checked });
      invalidate();
      $('resource-message').textContent = 'Saved. Restart Atlas to apply the resource settings.';
    } catch (error) { $('resource-message').textContent = error.message; }
    finally { button.disabled = false; }
  });

  return async function load() {
    invalidate();
    $('resource-preview').disabled = true;
    try {
      loaded = await api('/api/resources');
      $('resource-profile').value = loaded.selection.profile;
      $('resource-mode').value = loaded.selection.mode;
      $('resource-pruning').checked = loaded.selection.pruningEnabled;
      fill(loaded.effective);
      const provider = loaded.enrichment?.provider;
      $('resource-geo-status').textContent = provider?.mode === 'local'
        ? `GeoIP · local · ${provider.geography.stale ? 'stale' : provider.geography.state}. ASN · ${provider.asn.stale ? 'stale' : provider.asn.state}.`
        : `GeoIP · ${provider?.mode || 'unknown'}`;
      $('resource-usage').textContent = loaded.storage
        ? `Analytics · ${(loaded.storage.usedBytes / 1024 ** 2).toFixed(1)} MiB of ${(loaded.storage.quotaBytes / 1024 ** 3).toFixed(2)} GiB · ${loaded.storage.state}`
        : 'Analytics storage is available in continuous collection mode.';
      const storage = loaded.storage;
      const mib = value => value == null ? 'N/D' : `${(value / 1024 ** 2).toFixed(1)} MiB`;
      $('resource-storage-detail').textContent = storage
        ? `DB ${mib(storage.dbBytes)} · WAL ${mib(storage.walBytes)} · Optional databases ${mib(storage.projectionBytes)} · Backups ${mib(storage.backupBytes)} · Free ${mib(storage.freeBytes)}. ${storage.layout?.reclaimMode === 'incremental'
          ? 'Unused pages reclaimed in small batches.' : 'Physical compaction requires offline maintenance.'}${storage.reason ? ` Storage issue · ${storage.reason}.` : ''}`
        : '';
      $('resource-message').textContent = loaded.revision === loaded.running.revision
        ? 'Resource settings are active.' : 'Saved changes are waiting for an Atlas restart.';
    } catch (error) { $('resource-message').textContent = error.message; }
    finally { $('resource-preview').disabled = !loaded; }
  };
}
