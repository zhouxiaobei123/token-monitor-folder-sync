'use strict';

// Apply or restore Token Monitor's own multi-device sync settings so the app
// uploads to this plugin's loopback Hub instead of a remote Hub.
//
// The previous connection is written to a private backup before the first
// change. "Disable and restore" puts it back. The backup contains the previous
// Hub secret (if any), so it is written with mode 0600 and never shown in logs.

const fs = require('node:fs');
const path = require('node:path');

const BACKUP_VERSION = 1;
const BACKUP_KEYS = ['hubMode', 'hubUrl', 'secret', 'hubHostPort', 'syncUploadIntervalMs', 'deviceId'];

function loopbackHubUrl(port) {
  return `http://127.0.0.1:${port}`;
}

function normalizedUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function sameLoopback(settings, port) {
  return settings?.hubMode === 'client'
    && normalizedUrl(settings.hubUrl) === normalizedUrl(loopbackHubUrl(port));
}

function pickSettings(settings) {
  const picked = {};
  for (const key of BACKUP_KEYS) {
    if (Object.hasOwn(settings || {}, key)) picked[key] = settings[key];
  }
  return picked;
}

function readBackup(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed?.version !== BACKUP_VERSION || !parsed?.settings || typeof parsed.settings !== 'object') return null;
    return parsed;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`Cannot read the saved sync settings: ${error.message}`, { cause: error });
  }
}

function writeBackup(file, backup) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(backup, null, 2), { mode: 0o600 });
  try {
    fs.renameSync(temporary, file);
  } catch (error) {
    if (error.code !== 'EEXIST' && error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
    fs.rmSync(file, { force: true });
    fs.renameSync(temporary, file);
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function readAppSettings(host) {
  return host.call('app.settings');
}

function matches(settings, expected) {
  if (!settings) return false;
  if (expected.hubMode !== undefined && settings.hubMode !== expected.hubMode) return false;
  if (expected.hubUrl !== undefined && normalizedUrl(settings.hubUrl) !== normalizedUrl(expected.hubUrl)) return false;
  if (expected.hubHostPort !== undefined && Number(settings.hubHostPort) !== Number(expected.hubHostPort)) return false;
  return true;
}

async function waitForSettings(host, expected, delays = [0, 250, 1200]) {
  let last;
  for (const delay of delays) {
    if (delay) await sleep(delay);
    last = await readAppSettings(host);
    if (matches(last, expected)) return last;
  }
  throw new Error('Token Monitor did not apply the sync settings');
}

async function applyLoopback(host, { port, backupFile, logger = console } = {}) {
  const current = await readAppSettings(host);
  if (sameLoopback(current, port) && current.secret === '') {
    return { applied: true, already: true, backup: readBackup(backupFile), settings: current };
  }
  let backup = readBackup(backupFile);
  let createdBackup = false;
  if (!backup) {
    backup = {
      version: BACKUP_VERSION,
      savedAt: new Date().toISOString(),
      settings: pickSettings(current)
    };
    writeBackup(backupFile, backup);
    createdBackup = true;
  }
  const patch = {
    hubMode: 'client',
    hubUrl: loopbackHubUrl(port),
    secret: '',
    syncUploadIntervalMs: 0,
    deviceId: current.deviceId
  };
  try {
    await host.call('app.updateSettings', patch);
    const verified = await waitForSettings(host, patch);
    logger.log?.(`[folder-sync] applied loopback Hub ${patch.hubUrl}`);
    return { applied: true, already: false, createdBackup, backup, settings: verified };
  } catch (error) {
    if (createdBackup) {
      try { fs.rmSync(backupFile, { force: true }); } catch (_) {}
    }
    throw error;
  }
}

async function restorePrevious(host, { backupFile, logger = console } = {}) {
  const backup = readBackup(backupFile);
  if (!backup) return { restored: false, reason: 'no-backup' };
  const saved = { ...backup.settings };
  if (!Object.hasOwn(saved, 'hubMode')) saved.hubMode = 'local';
  if (saved.hubMode === 'client' && !String(saved.hubUrl || '').trim()) saved.hubMode = 'local';
  const patch = pickSettings(saved);
  await host.call('app.updateSettings', patch);
  const expected = { hubMode: patch.hubMode };
  if (patch.hubMode === 'client') expected.hubUrl = patch.hubUrl;
  if (patch.hubMode === 'host') expected.hubHostPort = patch.hubHostPort;
  const verified = await waitForSettings(host, expected);
  try { fs.rmSync(backupFile, { force: true }); } catch (_) {}
  logger.log?.(`[folder-sync] restored previous sync mode ${patch.hubMode}`);
  return { restored: true, settings: verified };
}

module.exports = {
  BACKUP_VERSION,
  loopbackHubUrl,
  sameLoopback,
  readBackup,
  writeBackup,
  applyLoopback,
  restorePrevious,
  readAppSettings
};
