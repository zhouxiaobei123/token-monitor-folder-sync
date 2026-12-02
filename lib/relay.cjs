'use strict';

// Folder relay for Token Monitor.
//
// Each device runs a private local Hub (the official Hub code) and writes one
// snapshot file for *its own* device into a shared folder. The folder can be
// replicated by any file-sync tool (Verysync/微力同步, Syncthing, etc.). On every
// device the relay reads the other devices' snapshot files and feeds them into
// the local Hub, so the local Hub's /api/stats already contains every device.
//
// Design notes:
// - One writer per file: a device only exports the record whose deviceId equals
//   its own app deviceId. Remote files are never rewritten, which avoids
//   split-brain conflicts and write amplification.
// - receivedAt is stripped from the snapshot. The receiving Hub stamps its own
//   receivedAt on ingest, so the file is deterministic and unchanged usage does
//   not churn the sync folder.
// - Imports are content-hash gated; an unchanged file is not re-ingested.
// - Verysync conflict copies (*.sync-conflict-*.json) are considered, and the
//   candidate with the newest record.updatedAt wins.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const FORMAT = 'token-monitor-folder-sync';
const FORMAT_VERSION = 1;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const STATE_VERSION = 1;

function nowIso() {
  return new Date().toISOString();
}

function safeDeviceId(deviceId) {
  return String(deviceId || '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'device';
}

function fileNameForDevice(deviceId) {
  const digest = crypto.createHash('sha256').update(String(deviceId)).digest('hex').slice(0, 10);
  return `${safeDeviceId(deviceId)}-${digest}.json`;
}

function stableRecord(record) {
  const copy = { ...record };
  delete copy.receivedAt;
  return copy;
}

function hashRecord(record) {
  return crypto.createHash('sha256').update(JSON.stringify(stableRecord(record))).digest('hex');
}

function parseTime(value) {
  const ms = Date.parse(value || '');
  return Number.isFinite(ms) ? ms : 0;
}

function readJsonFile(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
    throw new Error(`Snapshot exceeds ${MAX_FILE_BYTES} bytes or is not a regular file`);
  }
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) throw new Error('Snapshot is empty');
  return JSON.parse(text);
}

function atomicWriteJson(file, value, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(temporary, JSON.stringify(value), { mode });
  try {
    fs.renameSync(temporary, file);
  } catch (error) {
    if (error.code !== 'EEXIST' && error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
    fs.rmSync(file, { force: true });
    fs.renameSync(temporary, file);
  }
}

function extractRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.record && typeof value.record === 'object' && !Array.isArray(value.record)) {
    return value.record;
  }
  return value;
}

function createFolderRelay({
  hub,
  folder,
  getLocalDeviceId,
  pollMs = 5000,
  minWriteIntervalMs = 15000,
  stateFile = '',
  logger = console,
  onStatus = () => {}
} = {}) {
  if (!hub || typeof hub.getDevices !== 'function' || typeof hub.ingest !== 'function') {
    throw new Error('createFolderRelay requires a Hub instance');
  }

  let root = '';
  let devicesDir = '';
  let started = false;
  let closed = false;
  let pollTimer = null;
  let importDebounce = null;
  let stateSaveTimer = null;
  let chain = Promise.resolve();
  let lastExportAt = '';
  let lastImportAt = '';
  let lastError = null;
  let lastErrorAt = '';
  let lastWriteMs = 0;
  let lastExportedHash = '';
  let pendingExport = null;
  let watcher = null;
  let importedAtByDevice = new Map();
  let importErrors = [];
  let localDeviceFileConflict = false;
  let localDeviceIdCache = '';
  let localDeviceIdCacheAt = 0;
  let exportCount = 0;
  let importCount = 0;
  const hashes = new Map();

  function setFolder(nextFolder) {
    root = path.resolve(String(nextFolder || '').trim());
    devicesDir = path.join(root, 'devices');
  }
  if (folder) setFolder(folder);

  function emit() {
    if (closed) return;
    try { onStatus(status()); } catch (error) { logger.warn?.(`[folder-sync] status callback failed: ${error?.message || error}`); }
  }

  function setError(error) {
    lastError = String(error?.message || error || '');
    lastErrorAt = nowIso();
  }

  function clearError() {
    lastError = null;
    lastErrorAt = '';
  }

  async function resolveLocalDeviceId(force = false) {
    if (!getLocalDeviceId) return '';
    const now = Date.now();
    if (!force && localDeviceIdCache && now - localDeviceIdCacheAt < 10000) return localDeviceIdCache;
    try {
      const value = await getLocalDeviceId();
      localDeviceIdCache = String(value || '').trim();
      localDeviceIdCacheAt = now;
      return localDeviceIdCache;
    } catch (error) {
      setError(error);
      return localDeviceIdCache;
    }
  }

  function loadState() {
    if (!stateFile) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (parsed?.version !== STATE_VERSION || !parsed?.hashes || typeof parsed.hashes !== 'object') return;
      for (const [deviceId, hash] of Object.entries(parsed.hashes)) {
        if (typeof deviceId === 'string' && typeof hash === 'string' && hash.length === 64) hashes.set(deviceId, hash);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') logger.warn?.(`[folder-sync] could not read relay state: ${error.message}`);
    }
  }

  function saveStateNow() {
    if (!stateFile) return;
    try {
      atomicWriteJson(stateFile, {
        version: STATE_VERSION,
        savedAt: nowIso(),
        hashes: Object.fromEntries(hashes)
      });
    } catch (error) {
      setError(error);
    }
  }

  function saveStateSoon() {
    if (!stateFile || stateSaveTimer) return;
    stateSaveTimer = setTimeout(() => {
      stateSaveTimer = null;
      saveStateNow();
    }, 400);
    stateSaveTimer.unref?.();
  }

  function pruneHashes() {
    const known = new Set(hub.getDevices().map(record => record?.deviceId).filter(Boolean));
    for (const deviceId of [...hashes.keys()]) {
      if (!known.has(deviceId)) hashes.delete(deviceId);
    }
  }

  function filePathFor(deviceId) {
    return path.join(devicesDir, fileNameForDevice(deviceId));
  }

  function writeExport(job) {
    const envelope = {
      format: FORMAT,
      version: FORMAT_VERSION,
      deviceId: job.deviceId,
      exportedAt: nowIso(),
      record: job.record
    };
    atomicWriteJson(job.file, envelope);
    lastWriteMs = Date.now();
    lastExportedHash = job.hash;
    lastExportAt = nowIso();
    exportCount += 1;
    clearError();
  }

  async function exportLocal() {
    const localDeviceId = await resolveLocalDeviceId();
    if (!localDeviceId) {
      pendingExport = null;
      return;
    }
    const record = hub.getDevices().find(item => item?.deviceId === localDeviceId);
    if (!record) {
      pendingExport = null;
      return;
    }
    const stable = stableRecord(record);
    const hash = hashRecord(stable);
    const file = filePathFor(localDeviceId);
    const exists = fs.existsSync(file);
    if (exists && hash === lastExportedHash) {
      pendingExport = null;
      return;
    }
    pendingExport = { deviceId: localDeviceId, file, hash, record: stable };
    const now = Date.now();
    // Coalesce frequent live uploads: never rewrite more often than the
    // configured interval, but always write the newest pending snapshot.
    if (exists && now - lastWriteMs < minWriteIntervalMs) return;
    writeExport(pendingExport);
    pendingExport = null;
  }

  function listSnapshotFiles() {
    let names;
    try {
      names = fs.readdirSync(devicesDir);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    return names
      .filter(name => name.endsWith('.json') && !name.startsWith('.'))
      .map(name => path.join(devicesDir, name));
  }

  function collectCandidates() {
    const candidates = new Map();
    const errors = [];
    for (const file of listSnapshotFiles()) {
      let parsed;
      try {
        parsed = readJsonFile(file);
      } catch (error) {
        errors.push({ file: path.basename(file), error: error.message });
        continue;
      }
      const record = extractRecord(parsed);
      if (!record || typeof record.deviceId !== 'string' || !record.deviceId) {
        errors.push({ file: path.basename(file), error: 'Snapshot has no deviceId' });
        continue;
      }
      const updatedMs = parseTime(record.updatedAt || record.receivedAt);
      let mtimeMs = 0;
      try { mtimeMs = fs.statSync(file).mtimeMs; } catch (_) {}
      const candidate = { file, fileName: path.basename(file), record, updatedMs, mtimeMs };
      const previous = candidates.get(record.deviceId);
      if (!previous || updatedMs > previous.updatedMs
        || (updatedMs === previous.updatedMs && mtimeMs > previous.mtimeMs)) {
        candidates.set(record.deviceId, candidate);
      }
    }
    return { candidates, errors };
  }

  async function importRemote() {
    const { candidates, errors } = collectCandidates();
    importErrors = errors.slice(-20);
    if (errors.length > 0) setError(errors[errors.length - 1].error);
    const localDeviceId = await resolveLocalDeviceId();
    const known = new Set(hub.getDevices().map(record => record?.deviceId).filter(Boolean));
    let changed = false;

    for (const [deviceId, candidate] of candidates) {
      if (localDeviceId && deviceId === localDeviceId) {
        const hash = hashRecord(candidate.record);
        localDeviceFileConflict = Boolean(lastExportedHash) && hash !== lastExportedHash;
        continue;
      }
      const hash = hashRecord(candidate.record);
      if (hashes.get(deviceId) === hash && known.has(deviceId)) continue;
      try {
        hub.ingest(candidate.record);
        hashes.set(deviceId, hash);
        importedAtByDevice.set(deviceId, nowIso());
        known.add(deviceId);
        lastImportAt = nowIso();
        importCount += 1;
        changed = true;
        clearError();
      } catch (error) {
        setError(error);
        importErrors.push({ file: candidate.fileName, error: String(error?.message || error) });
        importErrors = importErrors.slice(-20);
      }
    }
    if (changed) saveStateSoon();
  }

  async function doTick({ exportOnly = false, importOnly = false } = {}) {
    if (!started || closed) return status();
    try {
      if (!devicesDir) throw new Error('Sync folder is not configured');
      fs.mkdirSync(devicesDir, { recursive: true, mode: 0o700 });
      if (!importOnly) await exportLocal();
      if (!exportOnly) await importRemote();
      if (pendingExport) {
        const now = Date.now();
        if (!fs.existsSync(pendingExport.file) || now - lastWriteMs >= minWriteIntervalMs) {
          writeExport(pendingExport);
          pendingExport = null;
        }
      }
    } catch (error) {
      setError(error);
    }
    emit();
    return status();
  }

  function scheduleImport() {
    if (!started || closed || importDebounce) return;
    importDebounce = setTimeout(() => {
      importDebounce = null;
      void tick({ importOnly: true });
    }, 1200);
    importDebounce.unref?.();
  }

  function startWatcher() {
    if (!devicesDir) return;
    try {
      watcher = fs.watch(devicesDir, { persistent: true }, () => scheduleImport());
      watcher.on?.('error', error => {
        setError(error);
        try { watcher?.close(); } catch (_) {}
        watcher = null;
      });
    } catch (error) {
      // Polling still works on platforms where fs.watch cannot observe this dir.
      logger.warn?.(`[folder-sync] folder watch unavailable: ${error.message}`);
      watcher = null;
    }
  }

  function status() {
    const hubDevices = hub.getDevices();
    const byId = new Map(hubDevices.map(record => [record?.deviceId, record]));
    let fileInfo = new Map();
    try {
      const { candidates } = collectCandidates();
      fileInfo = candidates;
    } catch (_) {}
    const ids = new Set([...byId.keys(), ...fileInfo.keys()].filter(Boolean));
    const devices = [...ids].map(deviceId => {
      const record = byId.get(deviceId) || fileInfo.get(deviceId)?.record || {};
      const file = fileInfo.get(deviceId) || null;
      const isLocal = Boolean(localDeviceIdCache) && deviceId === localDeviceIdCache;
      return {
        deviceId,
        isLocal,
        file: file?.fileName || '',
        updatedAt: record.updatedAt || '',
        receivedAt: record.receivedAt || '',
        importedAt: importedAtByDevice.get(deviceId) || '',
        state: isLocal ? 'local' : (file ? (hashes.get(deviceId) ? 'synced' : 'pending') : 'file-missing')
      };
    }).sort((a, b) => (a.isLocal === b.isLocal ? String(a.deviceId).localeCompare(String(b.deviceId)) : a.isLocal ? -1 : 1));
    return {
      state: started ? 'running' : 'stopped',
      folder: root,
      devicesDir,
      localDeviceId: localDeviceIdCache,
      localDeviceFileConflict,
      lastExportAt,
      lastImportAt,
      lastError,
      lastErrorAt,
      importErrors,
      exportCount,
      importCount,
      devices
    };
  }

  function tick(options) {
    chain = chain.then(() => doTick(options)).catch(error => {
      setError(error);
      emit();
      return status();
    });
    return chain;
  }

  async function start() {
    if (started) return status();
    if (!root) throw new Error('Sync folder is not configured');
    closed = false;
    fs.mkdirSync(devicesDir, { recursive: true, mode: 0o700 });
    loadState();
    pruneHashes();
    started = true;
    lastExportedHash = '';
    lastWriteMs = 0;
    await tick();
    startWatcher();
    pollTimer = setInterval(() => { void tick(); }, Math.max(1000, pollMs));
    pollTimer.unref?.();
    return status();
  }

  async function stop() {
    if (!started && !closed) {
      emit();
      return status();
    }
    started = false;
    closed = true;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    if (importDebounce) clearTimeout(importDebounce);
    importDebounce = null;
    if (stateSaveTimer) clearTimeout(stateSaveTimer);
    stateSaveTimer = null;
    try { watcher?.close(); } catch (_) {}
    watcher = null;
    saveStateNow();
    // Let an in-flight tick settle before reporting stopped.
    await chain.catch(() => {});
    emit();
    return status();
  }

  function syncNow() {
    return tick();
  }

  return {
    start,
    stop,
    syncNow,
    tick,
    status,
    setFolder,
    get folder() { return root; },
    get devicesDir() { return devicesDir; }
  };
}

module.exports = {
  FORMAT,
  FORMAT_VERSION,
  createFolderRelay,
  fileNameForDevice,
  hashRecord,
  stableRecord,
  atomicWriteJson,
  readJsonFile
};
