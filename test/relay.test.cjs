'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createHub } = require(path.join(__dirname, '..', 'vendor', 'hub', 'server.js'));
const { createFolderRelay } = require(path.join(__dirname, '..', 'lib', 'relay.cjs'));

const quiet = { log() {}, warn() {}, error() {} };

function tempDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `tm-folder-sync-${name}-`));
}

function makeRecord(deviceId, today, updatedAt = new Date().toISOString()) {
  return {
    deviceId,
    hostname: deviceId,
    platform: 'win32',
    updatedAt,
    periods: {
      today: { totalTokens: today, costUsd: today / 1000 },
      month: { totalTokens: today * 2, costUsd: today / 500 },
      allTime: { totalTokens: today * 3, costUsd: today / 250 }
    }
  };
}

function makeHub(dir) {
  return createHub({
    port: 0,
    host: '127.0.0.1',
    secret: '',
    dataFile: path.join(dir, 'devices.json'),
    persistIntervalMs: 0,
    logger: quiet
  });
}

function listedSnapshot(folder, deviceId) {
  const devicesDir = path.join(folder, 'devices');
  const files = fs.readdirSync(devicesDir).filter(name => name.endsWith('.json') && !name.startsWith('.'));
  for (const file of files) {
    const data = JSON.parse(fs.readFileSync(path.join(devicesDir, file), 'utf8'));
    if (data.record?.deviceId === deviceId) return { file, data };
  }
  return null;
}

test('relays a device record through the folder and keeps totals', async () => {
  const dirA = tempDir('a');
  const dirB = tempDir('b');
  const folder = tempDir('shared');
  const hubA = makeHub(dirA);
  const hubB = makeHub(dirB);
  const relayA = createFolderRelay({
    hub: hubA,
    folder,
    getLocalDeviceId: async () => 'device-a',
    minWriteIntervalMs: 0,
    pollMs: 60000,
    stateFile: path.join(dirA, 'relay-state.json'),
    logger: quiet
  });
  const relayB = createFolderRelay({
    hub: hubB,
    folder,
    getLocalDeviceId: async () => 'device-b',
    minWriteIntervalMs: 0,
    pollMs: 60000,
    stateFile: path.join(dirB, 'relay-state.json'),
    logger: quiet
  });

  hubA.ingest(makeRecord('device-a', 123));
  await relayA.start();
  await relayA.syncNow();
  const snapshot = listedSnapshot(folder, 'device-a');
  assert.ok(snapshot, 'device A snapshot should exist');
  assert.equal(snapshot.data.record.deviceId, 'device-a');
  assert.equal(snapshot.data.record.receivedAt, undefined);

  await relayB.start();
  await relayB.syncNow();
  const imported = hubB.getDevices().find(record => record.deviceId === 'device-a');
  assert.ok(imported, 'device A should be imported into hub B');
  assert.equal(imported.periods.today.totalTokens, 123);
  assert.equal(hubB.getStats().periods.today.totalTokens, 123);

  await relayA.stop();
  await relayB.stop();
  fs.rmSync(dirA, { recursive: true, force: true });
  fs.rmSync(dirB, { recursive: true, force: true });
  fs.rmSync(folder, { recursive: true, force: true });
});

test('updates a changed record and skips an unchanged one', async () => {
  const dirA = tempDir('a2');
  const dirB = tempDir('b2');
  const folder = tempDir('shared2');
  const hubA = makeHub(dirA);
  const hubB = makeHub(dirB);
  const relayA = createFolderRelay({
    hub: hubA, folder, getLocalDeviceId: async () => 'device-a',
    minWriteIntervalMs: 0, pollMs: 60000, logger: quiet
  });
  const relayB = createFolderRelay({
    hub: hubB, folder, getLocalDeviceId: async () => 'device-b',
    minWriteIntervalMs: 0, pollMs: 60000, logger: quiet
  });
  let ingestCount = 0;
  const originalIngest = hubB.ingest.bind(hubB);
  hubB.ingest = payload => { ingestCount += 1; return originalIngest(payload); };

  hubA.ingest(makeRecord('device-a', 100, '2026-12-02T00:00:00.000Z'));
  await relayA.start();
  await relayB.start();
  await relayB.syncNow();
  assert.equal(hubB.getDevices().find(record => record.deviceId === 'device-a').periods.today.totalTokens, 100);
  const firstCount = ingestCount;

  await relayA.syncNow();
  await relayB.syncNow();
  assert.equal(ingestCount, firstCount, 'unchanged snapshot should not be re-ingested');

  hubA.ingest(makeRecord('device-a', 220, '2026-12-02T01:00:00.000Z'));
  await relayA.syncNow();
  await relayB.syncNow();
  assert.equal(hubB.getDevices().find(record => record.deviceId === 'device-a').periods.today.totalTokens, 220);
  assert.equal(ingestCount, firstCount + 1);

  await relayA.stop();
  await relayB.stop();
  fs.rmSync(dirA, { recursive: true, force: true });
  fs.rmSync(dirB, { recursive: true, force: true });
  fs.rmSync(folder, { recursive: true, force: true });
});

test('picks the newest record when a Verysync conflict copy exists', async () => {
  const dirA = tempDir('a3');
  const dirB = tempDir('b3');
  const folder = tempDir('shared3');
  const hubA = makeHub(dirA);
  const hubB = makeHub(dirB);
  const relayB = createFolderRelay({
    hub: hubB, folder, getLocalDeviceId: async () => 'device-b',
    minWriteIntervalMs: 0, pollMs: 60000, logger: quiet
  });
  const devicesDir = path.join(folder, 'devices');
  fs.mkdirSync(devicesDir, { recursive: true });
  const oldRecord = makeRecord('device-a', 10, '2026-12-01T00:00:00.000Z');
  const newRecord = makeRecord('device-a', 99, '2026-12-02T00:00:00.000Z');
  fs.writeFileSync(path.join(devicesDir, 'device-a-main.json'), JSON.stringify({ format: 'token-monitor-folder-sync', version: 1, deviceId: 'device-a', record: oldRecord }));
  fs.writeFileSync(path.join(devicesDir, 'device-a-main.sync-conflict-20261202.json'), JSON.stringify({ format: 'token-monitor-folder-sync', version: 1, deviceId: 'device-a', record: newRecord }));

  await relayB.start();
  await relayB.syncNow();
  assert.equal(hubB.getDevices().find(record => record.deviceId === 'device-a').periods.today.totalTokens, 99);
  await relayB.stop();
  fs.rmSync(dirA, { recursive: true, force: true });
  fs.rmSync(dirB, { recursive: true, force: true });
  fs.rmSync(folder, { recursive: true, force: true });
});

test('ignores invalid files and reports them without crashing', async () => {
  const dirB = tempDir('b4');
  const folder = tempDir('shared4');
  const hubB = makeHub(dirB);
  const relayB = createFolderRelay({
    hub: hubB, folder, getLocalDeviceId: async () => 'device-b',
    minWriteIntervalMs: 0, pollMs: 60000, logger: quiet
  });
  fs.mkdirSync(path.join(folder, 'devices'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'devices', 'broken.json'), '{ not json');
  await relayB.start();
  await relayB.syncNow();
  const status = relayB.status();
  assert.equal(status.state, 'running');
  assert.ok(status.importErrors.some(error => error.file === 'broken.json'));
  await relayB.stop();
  fs.rmSync(dirB, { recursive: true, force: true });
  fs.rmSync(folder, { recursive: true, force: true });
});

test('does not import the local device file and flags a foreign writer', async () => {
  const dirA = tempDir('a5');
  const folder = tempDir('shared5');
  const hubA = makeHub(dirA);
  const relayA = createFolderRelay({
    hub: hubA, folder, getLocalDeviceId: async () => 'device-a',
    minWriteIntervalMs: 0, pollMs: 60000, logger: quiet
  });
  hubA.ingest(makeRecord('device-a', 50));
  await relayA.start();
  await relayA.syncNow();
  const own = listedSnapshot(folder, 'device-a');
  assert.ok(own);
  // Simulate another machine writing the same Device ID.
  const foreign = makeRecord('device-a', 999, new Date(Date.now() + 60000).toISOString());
  fs.writeFileSync(path.join(folder, 'devices', own.file), JSON.stringify({ format: 'token-monitor-folder-sync', version: 1, deviceId: 'device-a', record: foreign }));
  await relayA.syncNow();
  const status = relayA.status();
  assert.ok(status.localDeviceFileConflict, 'local device conflict should be flagged');
  assert.equal(hubA.getDevices().find(record => record.deviceId === 'device-a').periods.today.totalTokens, 50);
  await relayA.stop();
  fs.rmSync(dirA, { recursive: true, force: true });
  fs.rmSync(folder, { recursive: true, force: true });
});
