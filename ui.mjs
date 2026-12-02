import { resolveLocale, t } from './i18n.mjs';

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : '—';
}

function errorCodes(message) {
  return [...String(message || '').matchAll(/([a-z][a-z0-9-]+):/g)].map(match => match[1]);
}

export function activate(ctx) {
  return {
    mount(container, context = {}) {
      let locale = resolveLocale(document.documentElement.lang || navigator.language);
      let latest = null;
      let snapshot = null;
      let disposed = false;
      let busy = false;
      let pushed = false;
      let needReload = false;
      let feedback = '';
      let feedbackError = false;
      const staticText = new Map();

      const root = node('section', `tfs-panel${context.surface === 'home' ? ' tfs-compact' : ''}`);
      const head = node('header', 'tfs-head');
      const heading = node('div', 'tfs-heading');
      const title = node('h2', 'tfs-title');
      const subtitle = node('p', 'tfs-subtitle');
      const badge = node('span', 'tfs-badge', '—');
      badge.dataset.state = 'starting';
      heading.append(title, subtitle);
      head.append(heading, badge);

      const alerts = node('div', 'tfs-alerts');
      const grid = node('div', 'tfs-grid');
      const fields = {
        folder: gridRow('label.folder'),
        hub: gridRow('label.hub'),
        device: gridRow('label.device'),
        devices: gridRow('label.devices'),
        lastExport: gridRow('label.lastExport'),
        lastImport: gridRow('label.lastImport')
      };
      const hubCode = node('code', 'tfs-code');
      const hubCopy = node('button', 'tfs-link-button');
      hubCopy.type = 'button';
      hubCopy.addEventListener('click', () => copyText(hubCode.textContent, hubCopy));
      fields.hub.value.append(hubCode, hubCopy);
      grid.append(fields.folder.row, fields.hub.row, fields.device.row, fields.devices.row, fields.lastExport.row, fields.lastImport.row);

      const actions = node('div', 'tfs-actions');
      const enableButton = node('button', 'tfs-button tfs-primary');
      enableButton.type = 'button';
      const disableButton = node('button', 'tfs-button tfs-danger');
      disableButton.type = 'button';
      const syncButton = node('button', 'tfs-button');
      syncButton.type = 'button';
      const openButton = node('button', 'tfs-button');
      openButton.type = 'button';
      const refreshButton = node('button', 'tfs-button tfs-quiet');
      refreshButton.type = 'button';
      actions.append(enableButton, syncButton, openButton, disableButton, refreshButton);

      const feedbackNode = node('p', 'tfs-feedback');
      feedbackNode.setAttribute('role', 'status');
      feedbackNode.setAttribute('aria-live', 'polite');

      const settingsBox = node('details', 'tfs-settings');
      const settingsSummary = node('summary', 'tfs-settings-summary');
      settingsBox.append(settingsSummary);
      const settingsBody = node('div', 'tfs-settings-body');
      settingsBox.append(settingsBody);

      const folderLabel = node('label', 'tfs-field');
      const folderTitle = node('span', 'tfs-field-title');
      const folderInput = node('input', 'tfs-input');
      folderInput.type = 'text';
      folderInput.spellcheck = false;
      folderInput.placeholder = 'D:\\Sync\\TokenMonitor';
      folderLabel.append(folderTitle, folderInput);
      const folderHint = node('p', 'tfs-hint');

      const portLabel = node('label', 'tfs-field');
      const portTitle = node('span', 'tfs-field-title');
      const portInput = node('input', 'tfs-input');
      portInput.type = 'number';
      portInput.min = '1024';
      portInput.max = '65535';
      portInput.step = '1';
      portLabel.append(portTitle, portInput);
      const portHint = node('p', 'tfs-hint');

      const minWriteLabel = node('label', 'tfs-field');
      const minWriteTitle = node('span', 'tfs-field-title');
      const minWriteInput = node('input', 'tfs-input');
      minWriteInput.type = 'number';
      minWriteInput.min = '2';
      minWriteInput.max = '600';
      minWriteInput.step = '1';
      minWriteLabel.append(minWriteTitle, minWriteInput);
      const minWriteHint = node('p', 'tfs-hint');

      const pollLabel = node('label', 'tfs-field');
      const pollTitle = node('span', 'tfs-field-title');
      const pollInput = node('input', 'tfs-input');
      pollInput.type = 'number';
      pollInput.min = '1';
      pollInput.max = '60';
      pollInput.step = '1';
      pollLabel.append(pollTitle, pollInput);
      const pollHint = node('p', 'tfs-hint');

      const settingsActions = node('div', 'tfs-settings-actions');
      const saveButton = node('button', 'tfs-button tfs-primary');
      saveButton.type = 'button';
      const reloadButton = node('button', 'tfs-button');
      reloadButton.type = 'button';
      const settingsFeedback = node('span', 'tfs-feedback');
      settingsFeedback.setAttribute('role', 'status');
      settingsActions.append(saveButton, reloadButton, settingsFeedback);
      settingsBody.append(folderLabel, folderHint, portLabel, portHint, minWriteLabel, minWriteHint, pollLabel, pollHint, settingsActions);

      const devicesBox = node('section', 'tfs-devices');
      const devicesTitle = node('h3', 'tfs-devices-title');
      const table = node('table', 'tfs-table');
      const thead = node('thead');
      const headRow = node('tr');
      const tableBody = node('tbody');
      const columns = ['label.deviceId', 'label.status', 'label.updatedAt', 'label.importedAt', 'label.file'];
      for (const key of columns) {
        const th = node('th');
        staticText.set(th, key);
        headRow.append(th);
      }
      thead.append(headRow);
      table.append(thead, tableBody);
      devicesBox.append(devicesTitle, table);

      const setupNote = node('p', 'tfs-note');
      const privacyNote = node('p', 'tfs-note tfs-note-quiet');
      const conflictNote = node('p', 'tfs-note tfs-note-quiet');
      root.append(head, alerts, grid, actions, feedbackNode, settingsBox, devicesBox, setupNote, privacyNote, conflictNote);
      container.append(root);

      for (const [element, key] of [
        [title, 'title'], [subtitle, 'subtitle'], [hubCopy, 'action.copy'],
        [enableButton, 'action.enable'], [disableButton, 'action.disable'],
        [syncButton, 'action.syncNow'], [openButton, 'action.openFolder'], [refreshButton, 'action.reload'],
        [settingsSummary, 'settings.title'], [folderTitle, 'settings.folder'], [folderHint, 'settings.folderHint'],
        [portTitle, 'settings.port'], [portHint, 'settings.portHint'],
        [minWriteTitle, 'settings.minWrite'], [minWriteHint, 'settings.minWriteHint'],
        [pollTitle, 'settings.poll'], [pollHint, 'settings.pollHint'],
        [saveButton, 'action.save'], [reloadButton, 'action.reload'],
        [devicesTitle, 'label.devices'],
        [setupNote, 'note.setup'], [privacyNote, 'note.privacy'], [conflictNote, 'note.conflict']
      ]) {
        staticText.set(element, key);
      }

      function refreshWords() {
        for (const [element, key] of staticText) element.textContent = t(locale, key);
        if (latest) render(latest);
        if (snapshot) renderSettingsFeedback();
        renderSettingsValues();
      }

      function gridRow(labelKey) {
        const row = node('div', 'tfs-grid-row');
        const label = node('span', 'tfs-grid-label');
        staticText.set(label, labelKey);
        const value = node('span', 'tfs-grid-value', '—');
        row.append(label, value);
        return { row, value };
      }

      function setFeedback(text, isError = false) {
        feedback = text;
        feedbackError = isError;
        feedbackNode.textContent = text;
        feedbackNode.classList.toggle('tfs-error', isError);
      }

      function alertText(message) {
        const text = String(message || '');
        const codes = errorCodes(text);
        let code = '';
        for (let index = codes.length - 1; index >= 0; index -= 1) {
          const candidate = codes[index];
          if (t(locale, `error.${candidate}`) !== `error.${candidate}`) { code = candidate; break; }
        }
        if (!code) return text;
        const translated = t(locale, `error.${code}`);
        const detail = text.replace(/^not-running:\s*/i, '').replace(new RegExp(`^${code}:\\s*`, 'i'), '');
        return detail && detail !== code && detail !== translated ? `${translated} (${detail})` : translated;
      }

      function badgeKey(status) {
        if (status?.state === 'error') return 'badge.error';
        if (status?.state === 'needsFolder') return 'badge.needsFolder';
        if (status?.state === 'stopped') return 'badge.stopped';
        if (status?.state === 'starting') return 'badge.starting';
        if (status?.appSyncApplied) return 'badge.applied';
        return 'badge.notApplied';
      }

      function renderDeviceRows(status) {
        tableBody.replaceChildren();
        const devices = status?.relay?.devices || [];
        if (devices.length === 0) {
          const row = node('tr');
          const cell = node('td', 'tfs-empty');
          cell.colSpan = 5;
          cell.textContent = t(locale, 'status.noDevices');
          row.append(cell);
          tableBody.append(row);
          return;
        }
        for (const device of devices) {
          const row = node('tr', device.isLocal ? 'tfs-device-local' : '');
          const idCell = node('td');
          const id = node('code', 'tfs-code', device.deviceId || '—');
          if (device.isLocal) {
            const tag = node('span', 'tfs-tag', t(locale, 'state.local'));
            idCell.append(id, ' ', tag);
          } else {
            idCell.append(id);
          }
          const stateCell = node('td');
          const stateText = t(locale, `state.${device.state}`);
          stateCell.textContent = stateText === `state.${device.state}` ? device.state : stateText;
          row.append(
            idCell,
            stateCell,
            node('td', '', formatTime(device.updatedAt)),
            node('td', '', formatTime(device.importedAt)),
            node('td', 'tfs-file', device.file || '—')
          );
          tableBody.append(row);
        }
      }

      function render(status) {
        latest = status;
        if (disposed) return;
        const key = badgeKey(status);
        badge.textContent = t(locale, key);
        badge.dataset.state = status?.state === 'error' ? 'error'
          : status?.state === 'stopped' ? 'stopped'
            : status?.state === 'needsFolder' ? 'needsFolder'
              : status?.appSyncApplied ? 'applied' : 'notApplied';
        const relay = status?.relay || {};
        fields.folder.value.textContent = status?.folder || relay.folder || t(locale, 'time.never');
        hubCode.textContent = status?.hubUrl || '—';
        hubCopy.disabled = !status?.hubUrl;
        fields.device.value.textContent = status?.app?.deviceId || relay.localDeviceId || '—';
        const synced = (relay.devices || []).filter(device => !device.isLocal).length;
        fields.devices.value.textContent = String(synced);
        fields.lastExport.value.textContent = formatTime(relay.lastExportAt);
        fields.lastImport.value.textContent = formatTime(relay.lastImportAt);
        renderDeviceRows(status);

        alerts.replaceChildren();
        const addAlert = (text, kind = 'warn') => {
          const item = node('p', `tfs-alert tfs-alert-${kind}`, text);
          item.setAttribute('role', 'alert');
          alerts.append(item);
        };
        if (status?.error) addAlert(alertText(status.error), 'error');
        else if (relay.lastError) addAlert(alertText(relay.lastError), 'error');
        if (status?.settingsError) addAlert(t(locale, 'alert.settingsInvalid'), 'warn');
        if (status?.state === 'needsFolder') addAlert(t(locale, 'alert.folderRequired'), 'info');
        if (status?.state === 'running' && !status.appSyncApplied && !status.error) addAlert(t(locale, 'alert.notApplied'), 'warn');
        if (status?.appSyncDrift) addAlert(t(locale, 'alert.drift'), 'warn');
        if (status && status.background === false) addAlert(t(locale, 'alert.background'), 'warn');
        if (relay.localDeviceFileConflict) addAlert(t(locale, 'alert.conflict'), 'warn');
        if (relay.importErrors?.length) {
          for (const error of relay.importErrors.slice(-3)) addAlert(`${error.file}: ${alertText(error.error)}`, 'warn');
        }

        enableButton.disabled = busy || !status;
        disableButton.disabled = busy || !status;
        syncButton.disabled = busy || !status || status.state !== 'running';
        openButton.disabled = busy || !status?.folder;
        refreshButton.disabled = busy;
        if (busy) enableButton.setAttribute('aria-busy', 'true');
        else enableButton.removeAttribute('aria-busy');
      }

      function renderSettingsValues() {
        if (!snapshot) return;
        const values = snapshot.values || {};
        if (document.activeElement !== folderInput) folderInput.value = values.folder || '';
        if (document.activeElement !== portInput) portInput.value = String(values.port ?? 17390);
        if (document.activeElement !== minWriteInput) minWriteInput.value = String(Math.round((values.minWriteIntervalMs ?? 15000) / 1000));
        if (document.activeElement !== pollInput) pollInput.value = String(Math.round((values.pollMs ?? 5000) / 1000));
        const readOnly = snapshot.readOnly === true || needReload;
        for (const input of [folderInput, portInput, minWriteInput, pollInput]) input.disabled = readOnly;
        saveButton.disabled = busy || readOnly || !hasDraftChanges();
        reloadButton.hidden = !needReload;
      }

      function renderSettingsFeedback() {
        if (!snapshot) {
          settingsFeedback.textContent = '';
          return;
        }
        if (snapshot.readOnly || snapshot.status === 'newer-schema') {
          settingsFeedback.textContent = t(locale, 'alert.settingsNewer');
        } else if (snapshot.status === 'invalid') {
          settingsFeedback.textContent = t(locale, 'alert.settingsInvalid');
        } else {
          settingsFeedback.textContent = '';
        }
      }

      function settingsDraft() {
        return {
          folder: folderInput.value.trim(),
          port: Number(portInput.value),
          minWriteIntervalMs: Math.round(Number(minWriteInput.value) * 1000),
          pollMs: Math.round(Number(pollInput.value) * 1000)
        };
      }

      function settingsEqual(a, b) {
        return String(a.folder || '') === String(b.folder || '')
          && Number(a.port) === Number(b.port)
          && Number(a.minWriteIntervalMs) === Number(b.minWriteIntervalMs)
          && Number(a.pollMs) === Number(b.pollMs);
      }

      function hasDraftChanges() {
        if (!snapshot) return false;
        const values = snapshot.values || {};
        return !settingsEqual(settingsDraft(), {
          folder: values.folder || '',
          port: values.port ?? 17390,
          minWriteIntervalMs: values.minWriteIntervalMs ?? 15000,
          pollMs: values.pollMs ?? 5000
        });
      }

      async function loadSettings() {
        try {
          snapshot = await ctx.host.call('settings.get');
          needReload = false;
          if (!String(snapshot?.values?.folder || '').trim()) settingsBox.open = true;
          renderSettingsValues();
          renderSettingsFeedback();
        } catch (error) {
          snapshot = null;
          needReload = true;
          settingsFeedback.textContent = t(locale, 'alert.settingsLoadFailed');
          reloadButton.hidden = false;
          void error;
        }
      }

      async function saveSettings() {
        if (!snapshot || snapshot.readOnly || needReload || busy) return false;
        const patch = settingsDraft();
        busy = true;
        renderSettingsValues();
        settingsFeedback.textContent = t(locale, 'action.save') + '…';
        try {
          snapshot = await ctx.host.call('settings.update', {
            schemaVersion: snapshot.schemaVersion,
            expectedRevision: snapshot.revision,
            patch
          });
          needReload = false;
          settingsFeedback.textContent = t(locale, 'settings.saved');
          if (ctx.backend?.call) {
            try {
              const next = await ctx.backend.call('refreshSettings');
              if (next) render(next);
            } catch (error) {
              settingsFeedback.textContent = `${t(locale, 'settings.saved')} ${alertText(error?.message || error)}`;
            }
          }
          return true;
        } catch (error) {
          const conflict = String(error?.message || error).includes('settings-conflict');
          needReload = conflict;
          settingsFeedback.textContent = t(locale, conflict ? 'alert.saveConflict' : 'alert.saveFailed');
          reloadButton.hidden = !conflict;
          return false;
        } finally {
          busy = false;
          renderSettingsValues();
        }
      }

      async function copyText(text, button) {
        try {
          if (ctx.app?.copyText) await ctx.app.copyText(text);
          else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
          else throw new Error('Clipboard unavailable');
          const old = button.textContent;
          button.textContent = t(locale, 'action.copied');
          setTimeout(() => { if (!disposed) button.textContent = old; }, 1200);
        } catch (_) {
          setFeedback(t(locale, 'action.copyFailed'), true);
        }
      }

      async function callBackend(method, successKey = '') {
        if (busy) return;
        if (method === 'enable' && snapshot && !snapshot.readOnly && !needReload && hasDraftChanges()) {
          const saved = await saveSettings();
          if (!saved) return;
        }
        if (busy) return;
        busy = true;
        setFeedback('');
        render(latest);
        renderSettingsValues();
        try {
          const result = await ctx.backend.call(method);
          if (result?.status) render(result.status);
          if (successKey) setFeedback(t(locale, successKey));
          if (method === 'enable' && result && result.applied) {
            setFeedback(t(locale, 'alert.enabled'));
            await loadSettings();
          }
          if (method === 'disable') {
            setFeedback(t(locale, result?.restored ? 'alert.disabled' : 'alert.restoredNone'));
            await loadSettings();
          }
          if (method === 'syncNow') setFeedback(t(locale, 'alert.synced'));
        } catch (error) {
          const message = String(error?.message || error);
          setFeedback(alertText(message), true);
          if (method === 'enable' && message.includes('folder-required')) {
            setFeedback(t(locale, 'alert.folderRequired'), true);
          }
        } finally {
          busy = false;
          if (latest) render(latest);
          renderSettingsValues();
        }
      }

      enableButton.addEventListener('click', () => { void callBackend('enable'); });
      syncButton.addEventListener('click', () => { void callBackend('syncNow'); });
      openButton.addEventListener('click', () => { void callBackend('openFolder'); });
      refreshButton.addEventListener('click', () => { void ctx.backend.call('status').then(render).catch(() => {}); });
      disableButton.addEventListener('click', () => {
        if (!window.confirm(t(locale, 'confirm.disable'))) return;
        void callBackend('disable');
      });
      saveButton.addEventListener('click', () => { void saveSettings(); });
      reloadButton.addEventListener('click', () => { void loadSettings(); });
      for (const input of [folderInput, portInput, minWriteInput, pollInput]) {
        input.addEventListener('input', () => {
          if (needReload) return;
          saveButton.disabled = busy || !hasDraftChanges();
        });
        input.addEventListener('keydown', event => {
          if (event.key === 'Enter') { event.preventDefault(); void saveSettings(); }
        });
      }

      const observer = new MutationObserver(() => {
        const next = resolveLocale(document.documentElement.lang || navigator.language);
        if (next === locale) return;
        locale = next;
        refreshWords();
      });
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });

      const unsubscribe = ctx.backend?.subscribe(value => {
        if (value && typeof value === 'object') {
          pushed = true;
          render(value);
        }
      });
      Promise.resolve().then(async () => {
        await loadSettings();
        if (disposed) return;
        try {
          const status = await ctx.backend.call('status');
          if (!pushed) render(status);
        } catch (error) {
          render({ state: 'error', error: String(error?.message || error), relay: { devices: [] } });
        }
      });

      render({ state: 'starting', relay: { devices: [] } });
      refreshWords();

      return {
        update(next) {
          if (next?.data && typeof next.data === 'object') render(next.data);
        },
        hasUnsavedChanges: () => Boolean(snapshot && !snapshot.readOnly && !needReload && hasDraftChanges()),
        dispose() {
          disposed = true;
          observer.disconnect();
          try { unsubscribe?.(); } catch (_) {}
          root.remove();
        }
      };
    }
  };
}
