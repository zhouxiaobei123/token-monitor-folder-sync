'use strict';

// Token Monitor folder-sync plugin backend.
//
// Runs the official Token Monitor Hub locally on 127.0.0.1 and relays each
// device's normalized record through a shared folder. Token Monitor itself is
// switched to "Connect to a hub" mode against this loopback Hub, so its normal
// dashboard, tray and devices view show the combined multi-device data.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const { createHub } = require('./vendor/hub/server.js');
const { createFolderRelay } = require('./lib/relay.cjs');
const appSync = require('./lib/appSync.cjs');

const VERSION = '1.0.0';
const DEFAULT_PORT = 17390;
const DEFAULT_POLL_MS = 5000;
const DEFAULT_MIN_WRITE_MS = 15000;
const SETTINGS_POLL_MS = 5000;
const APP_SETTINGS_TTL_MS = 10000;

function asMs(value, fallback, min, max) {
  const numeric = Math.floor(Number(value));
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, numeric));
}

function asPort(value) {
  const numeric = Math.floor(Number(value));
  if (!Number.isFinite(numeric) || numeric < 1024 || numeric > 65535) return DEFAULT_PORT;
  return numeric;
}

function normalizeFolder(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  return path.resolve(text);
}

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function settle(promise, ms, label, logger) {
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve('timeout'), ms);
    timer.unref?.();
  });
  try {
    const result = await Promise.race([promise, timeout]);
    if (result === 'timeout') logger.warn?.(`[folder-sync] ${label} timed out; continuing`);
    return result;
  } finally {
    clearTimeout(timer);
  }
}

function fail(code, detail) {
  return new Error(`${code}: ${detail}`);
}

exports.activate = async ({ dataDirectory, host, publish, log }) => {
  const logger = {
    log: message => log?.(String(message)),
    warn: message => log?.(String(message)),
    error: message => log?.(String(message))
  };
  const dataDir = path.resolve(dataDirectory);
  const hubDir = path.join(dataDir, 'hub');
  const backupFile = path.join(dataDir, 'app-sync-backup.json');
  const relayStateFile = path.join(dataDir, 'relay-state.json');

  let disposed = false;
  let manualStopped = false;
  let hub = null;
  let relay = null;
  let activeFolder = '';
  let activePort = 0;
  let activePollMs = 0;
  let activeMinWriteMs = 0;
  let appSettingsCache = null;
  let appSettingsAt = 0;
  let settingsSnapshot = null;
  let settingsError = '';
  let background = false;
  let reconcileBusy = null;
  let pollTimer = null;
  let lastPublished = '';
  let startedAt = new Date().toISOString();
  let status = {
    state: 'starting',
    version: VERSION,
    startedAt,
    folder: '',
    port: DEFAULT_PORT,
    hubUrl: appSync.loopbackHubUrl(DEFAULT_PORT),
    appSyncApplied: false,
    appSyncDrift: false,
    backupExists: false,
    background: false,
    app: null,
    relay: null,
    error: null,
    errorAt: '',
    settings: null
  };

  function statusSnapshot() {
    return {
      ...status,
      background,
      backupExists: fs.existsSync(backupFile),
      relay: relay ? relay.status() : null
    };
  }

  function emitStatus(patch = {}) {
    status = { ...status, ...patch };
    if (disposed) return;
    const snapshot = statusSnapshot();
    const signature = JSON.stringify({ ...snapshot, relay: snapshot.relay ? { ...snapshot.relay, importErrors: undefined } : null });
    if (signature === lastPublished) return;
    lastPublished = signature;
    try { publish(snapshot); } catch (_) {}
  }

  function setError(error, code = '') {
    const message = String(error?.message || error || 'Unknown error');
    emitStatus({ state: 'error', error: code ? `${code}: ${message}` : message, errorAt: new Date().toISOString() });
  }

  function clearError(patch = {}) {
    emitStatus({ error: null, errorAt: '', ...patch });
  }

  function getAppSettings(force = false) {
    if (!force && appSettingsCache && Date.now() - appSettingsAt < APP_SETTINGS_TTL_MS) {
      return Promise.resolve(appSettingsCache);
    }
    return host.call('app.settings').then(settings => {
      appSettingsCache = settings || {};
      appSettingsAt = Date.now();
      return appSettingsCache;
    }).catch(error => {
      logger.warn?.(`[folder-sync] could not read app settings: ${error?.message || error}`);
      return appSettingsCache;
    });
  }

  async function localDeviceId() {
    const settings = await getAppSettings();
    return String(settings?.deviceId || '');
  }

  function readPluginSettings() {
    return host.call('settings.get').then(snapshot => {
      settingsSnapshot = snapshot;
      settingsError = snapshot?.status && snapshot.status !== 'ready' ? String(snapshot.status) : '';
      return snapshot;
    }).catch(error => {
      settingsError = String(error?.message || error);
      logger.warn?.(`[folder-sync] could not read plugin settings: ${error.message}`);
      return null;
    });
  }

  function valuesFromSnapshot(snapshot) {
    const values = snapshot?.values || {};
    const folder = normalizeFolder(values.folder);
    return {
      folder,
      port: asPort(values.port),
      pollMs: asMs(values.pollMs, DEFAULT_POLL_MS, 1000, 60000),
      minWriteMs: asMs(values.minWriteIntervalMs, DEFAULT_MIN_WRITE_MS, 2000, 600000)
    };
  }

  function validateFolder(folder) {
    if (!folder) return 'empty';
    if (isInside(dataDir, folder)) return 'inside-plugin-data';
    try {
      const stat = fs.existsSync(folder) ? fs.statSync(folder) : null;
      if (stat && !stat.isDirectory()) return 'not-a-directory';
      fs.mkdirSync(path.join(folder, 'devices'), { recursive: true, mode: 0o700 });
      return '';
    } catch (error) {
      logger.warn?.(`[folder-sync] folder unavailable: ${error.message}`);
      return 'unwritable';
    }
  }

  async function stopComponents() {
    const oldRelay = relay;
    const oldHub = hub;
    relay = null;
    hub = null;
    activeFolder = '';
    activePort = 0;
    activePollMs = 0;
    activeMinWriteMs = 0;
    if (oldRelay) {
      await settle(oldRelay.stop(), 4000, 'relay stop', logger);
    }
    if (oldHub) {
      await settle(oldHub.stop(), 5000, 'hub stop', logger);
    }
  }

  function portAvailable(port) {
    return new Promise(resolve => {
      const probe = net.createServer();
      probe.once('error', () => resolve(false));
      probe.once('listening', () => probe.close(() => resolve(true)));
      probe.listen(port, '127.0.0.1');
    });
  }

  async function startComponents(values) {
    const folderProblem = validateFolder(values.folder);
    if (folderProblem) {
      const code = folderProblem === 'empty' ? 'folder-required' : `folder-${folderProblem}`;
      throw fail(code, 'Set a writable sync folder in the plugin settings');
    }
    await stopComponents();
    fs.mkdirSync(hubDir, { recursive: true, mode: 0o700 });
    const nextHub = createHub({
      port: values.port,
      host: '127.0.0.1',
      secret: '',
      syncSessionTitles: false,
      dataFile: path.join(hubDir, 'devices.json'),
      persistIntervalMs: 2000,
      logger
    });
    try {
      await nextHub.start();
    } catch (error) {
      await settle(nextHub.stop(), 3000, 'failed hub cleanup', logger);
      if (error?.code === 'EADDRINUSE') {
        throw fail('port-in-use', `127.0.0.1:${values.port} is already in use. Choose another port.`);
      }
      throw fail('hub-start-failed', error?.message || String(error));
    }
    const nextRelay = createFolderRelay({
      hub: nextHub,
      folder: values.folder,
      getLocalDeviceId: localDeviceId,
      pollMs: values.pollMs,
      minWriteIntervalMs: values.minWriteMs,
      stateFile: relayStateFile,
      logger,
      onStatus: relayStatus => emitStatus({ relay: relayStatus })
    });
    try {
      await nextRelay.start();
    } catch (error) {
      await settle(nextRelay.stop(), 3000, 'failed relay cleanup', logger);
      await settle(nextHub.stop(), 5000, 'failed hub cleanup', logger);
      throw fail('relay-start-failed', error?.message || String(error));
    }
    hub = nextHub;
    relay = nextRelay;
    activeFolder = values.folder;
    activePort = values.port;
    activePollMs = values.pollMs;
    activeMinWriteMs = values.minWriteMs;
    startedAt = new Date().toISOString();
    clearError({
      state: 'running',
      folder: activeFolder,
      port: activePort,
      hubUrl: appSync.loopbackHubUrl(activePort),
      startedAt,
      settings: { folder: values.folder, port: values.port, pollMs: values.pollMs, minWriteIntervalMs: values.minWriteMs },
      settingsError
    });
    logger.log?.(`[folder-sync] Hub listening on ${appSync.loopbackHubUrl(activePort)} · folder ${activeFolder}`);
  }

  async function refreshAppState() {
    const settings = await getAppSettings(true);
    if (!settings) {
      emitStatus({ app: null });
      return;
    }
    const backup = (() => { try { return appSync.readBackup(backupFile); } catch (_) { return null; } })();
    const applied = appSync.sameLoopback(settings, activePort || asPort(settingsSnapshot?.values?.port));
    const drift = Boolean(backup) && !applied && settings.hubMode !== 'local';
    emitStatus({
      app: {
        deviceId: settings.deviceId || '',
        hubMode: settings.hubMode || 'local',
        hubUrl: settings.hubUrl || '',
        hubHostPort: settings.hubHostPort,
        localDevice: settings.deviceId || ''
      },
      appSyncApplied: applied,
      appSyncDrift: drift,
      backupExists: Boolean(backup)
    });
  }

  async function reconcile(force = false) {
    if (reconcileBusy) return reconcileBusy;
    reconcileBusy = (async () => {
      await refreshAppState();
      const snapshot = await readPluginSettings();
      if (!snapshot) {
        emitStatus({ state: 'error', error: fail('settings-unavailable', settingsError || 'Plugin settings are unavailable') });
        return statusSnapshot();
      }
      const values = valuesFromSnapshot(snapshot);
      if (!values.folder) {
        manualStopped = false;
        await stopComponents();
        emitStatus({ state: 'needsFolder', folder: '', port: values.port, hubUrl: appSync.loopbackHubUrl(values.port), settings: values, error: null });
        return statusSnapshot();
      }
      if (manualStopped) {
        emitStatus({ state: 'stopped', settings: values, folder: values.folder, port: values.port, hubUrl: appSync.loopbackHubUrl(values.port) });
        return statusSnapshot();
      }
      const changed = !hub || !relay
        || values.folder !== activeFolder
        || values.port !== activePort
        || values.pollMs !== activePollMs
        || values.minWriteMs !== activeMinWriteMs;
      if (changed) {
        const previousPort = activePort;
        if (hub && values.port !== previousPort && !(await portAvailable(values.port))) {
          setError(fail('port-in-use', `127.0.0.1:${values.port} is already in use. Choose another port.`));
          return statusSnapshot();
        }
        const wasApplied = appSync.sameLoopback(await getAppSettings(true), previousPort || values.port);
        await startComponents(values);
        if (wasApplied && previousPort && previousPort !== activePort) {
          try {
            await appSync.applyLoopback(host, { port: activePort, backupFile, logger });
          } catch (error) {
            setError(error, 'app-sync-failed');
          }
        }
        await refreshAppState();
        emitStatus({ settingsError });
      } else {
        emitStatus({ settings: values, settingsError });
      }
      return statusSnapshot();
    })().catch(error => {
      setError(error);
      return statusSnapshot();
    }).finally(() => {
      reconcileBusy = null;
    });
    return reconcileBusy;
  }

  async function enable() {
    manualStopped = false;
    await reconcile(true);
    if (!relay || !hub) {
      const current = statusSnapshot();
      throw fail(current.error ? 'not-running' : 'folder-required', current.error || 'Set a sync folder first');
    }
    try {
      const result = await appSync.applyLoopback(host, { port: activePort, backupFile, logger });
      await refreshAppState();
      clearError({ state: 'running', appSyncApplied: true, appSyncDrift: false, backupExists: true });
      return { status: statusSnapshot(), applied: true, already: result.already === true };
    } catch (error) {
      setError(error, 'app-sync-failed');
      throw fail('app-sync-failed', error?.message || String(error));
    }
  }

  async function disable() {
    if (!fs.existsSync(backupFile)) {
      const settings = await getAppSettings(true);
      if (appSync.sameLoopback(settings, activePort)) {
        throw fail('restore-unavailable', 'No saved previous settings. Switch Token Monitor back to Local mode in its Multi-device Sync settings first.');
      }
      await stopComponents();
      manualStopped = true;
      emitStatus({ state: 'stopped', appSyncApplied: false, appSyncDrift: false });
      return { status: statusSnapshot(), restored: false, reason: 'no-backup' };
    }
    try {
      const result = await appSync.restorePrevious(host, { backupFile, logger });
      await stopComponents();
      manualStopped = true;
      await getAppSettings(true);
      emitStatus({ state: 'stopped', appSyncApplied: false, appSyncDrift: false, backupExists: false });
      return { status: statusSnapshot(), restored: true, previous: result.settings?.hubMode || 'local' };
    } catch (error) {
      setError(error, 'restore-failed');
      throw fail('restore-failed', error?.message || String(error));
    }
  }

  async function syncNow() {
    await reconcile(true);
    if (!relay) throw fail('not-running', 'The folder sync service is not running');
    await relay.syncNow();
    return statusSnapshot();
  }

  function openFolder() {
    const folder = activeFolder || normalizeFolder(settingsSnapshot?.values?.folder);
    if (!folder) throw fail('folder-required', 'Set a sync folder first');
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const platform = process.platform;
    const command = platform === 'win32'
      ? path.join(process.env.WINDIR || 'C:\\Windows', 'explorer.exe')
      : platform === 'darwin' ? 'open' : 'xdg-open';
    try {
      const child = spawn(command, [folder], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', error => logger.warn?.(`[folder-sync] could not open folder: ${error.message}`));
      child.unref();
      return true;
    } catch (error) {
      throw fail('open-folder-failed', error?.message || String(error));
    }
  }

  await reconcile(true);
  pollTimer = setInterval(() => { void reconcile(false); }, SETTINGS_POLL_MS);
  pollTimer.unref?.();

  return {
    async call(method, args) {
      if (method === 'status') return statusSnapshot();
      if (method === 'enable') return enable();
      if (method === 'disable') return disable();
      if (method === 'syncNow') return syncNow();
      if (method === 'refreshSettings') {
        manualStopped = false;
        await reconcile(true);
        return statusSnapshot();
      }
      if (method === 'openFolder') { openFolder(); return statusSnapshot(); }
      if (method === 'appSettings') {
        const settings = await getAppSettings(true);
        return settings ? {
          deviceId: settings.deviceId || '',
          hubMode: settings.hubMode || 'local',
          hubUrl: settings.hubUrl || '',
          hubHostPort: settings.hubHostPort
        } : null;
      }
      throw fail('unknown-method', String(method));
    },
    update(context) {
      if (typeof context?.background === 'boolean' && context.background !== background) {
        background = context.background;
        emitStatus({});
      }
    },
    async dispose() {
      disposed = true;
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
      await stopComponents();
    }
  };
};
