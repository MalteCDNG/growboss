/* global AbortController, AbortSignal, Buffer, URL, console, fetch, process, require */
/* eslint-disable @typescript-eslint/no-require-imports -- Opt-in CommonJS harness runs in the API container. */

// Run from /app in the API container. Never use existing node identities or real WLAN fixtures.
// DELETE verifies revocation and removes the private archive; stdout contains public IDs only.
if (process.env.RUN_NODE_SETUP_INTEGRATION !== '1') {
  console.error('Set RUN_NODE_SETUP_INTEGRATION=1 to run the disposable node setup integration.');
  process.exit(2);
}

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { lstat, readFile, unlink } = require('node:fs/promises');
const { resolve } = require('node:path');
const { setTimeout: scheduleDeadline, clearTimeout: cancelDeadline } = require('node:timers');
const { setTimeout: sleep } = require('node:timers/promises');
const { PrismaClient } = require(resolve('apps/api/node_modules/@prisma/client'));
const mqtt = require(resolve('apps/api/node_modules/mqtt'));

const apiUrl = process.env.API_URL ?? 'http://127.0.0.1:3001';
const mqttUrl = process.env.MQTT_URL;
const credentialsDirectory = process.env.NODE_CREDENTIALS_DIR;
assert.ok(mqttUrl && credentialsDirectory, 'MQTT_URL and NODE_CREDENTIALS_DIR are required.');

const requestId = randomUUID();
const displayName = `QA Node Setup ${requestId}`;
const firmwareVersion = 'qa-node-setup-1.0';
const deniedKey = `GB-QA-DENIED-${randomUUID()}`;
const controller = new AbortController();
const stop = () => controller.abort();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
const db = new PrismaClient({ log: [], errorFormat: 'minimal' });
let own;
let backend;
let nodeId;
let nodeKey;
let buildId;
let credentialPath;
let nodePassword = ''; // Private QA secret stays in memory only until revocation is verified.
let stage = 'initialization';
let failed = false;
let identified = false;

const hardware = {
  soil: { enabled: true, pin: 34, dryRaw: 3000, wetRaw: 1000 },
  tank: { enabled: true, pin: 35, emptyRaw: 1000, fullRaw: 3000 },
  pump: { enabled: true, pin: 26, activeHigh: true, flowMlPerSecond: 10 },
  light: { enabled: true, pin: 27, activeHigh: true },
};
const fixture = {
  requestId,
  displayName,
  board: 'esp32',
  // Public fictional values: no actual home-network credentials enter this test.
  network: {
    mode: 'wifi',
    ssid: 'Growboss-Public-QA-Fixture',
    password: 'PUBLIC-QA-FIXTURE-ONLY',
    mqttHost: '192.0.2.1',
    mqttPort: 1883,
  },
  hardware,
};

function printIdentity() {
  if (!identified && nodeId && nodeKey && buildId) {
    console.log(JSON.stringify({ nodeId, nodeKey, buildId }));
    identified = true;
  }
}

async function api(path, method = 'GET', body, expectedStatus = 200) {
  const response = await fetch(new URL(path, apiUrl), {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
  });
  assert.equal(response.status, expectedStatus, 'Unexpected API status.');
  return response;
}

async function waitFor(check, timeout = 15000, interval = 250) {
  const deadline = Date.now() + timeout;
  do {
    controller.signal.throwIfAborted();
    const value = await check();
    if (value) return value;
    await sleep(interval, undefined, { signal: controller.signal });
  } while (Date.now() < deadline);
  throw new Error('The integration condition did not become true before its deadline.');
}

async function bounded(operation, timeout = 6000, cancel = () => undefined) {
  if (controller.signal.aborted) {
    cancel();
    controller.signal.throwIfAborted();
  }
  let timer;
  let abort;
  const deadline = new Promise((_resolve, reject) => {
    const expired = () => {
      cancel();
      reject(new Error('The MQTT operation did not finish before its deadline.'));
    };
    timer = scheduleDeadline(expired, timeout);
    abort = expired;
    controller.signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([Promise.resolve().then(operation), deadline]);
  } finally {
    cancelDeadline(timer);
    controller.signal.removeEventListener('abort', abort);
  }
}

async function connect(username, password) {
  const client = mqtt.connect(mqttUrl, {
    username,
    password,
    clientId: `growboss-node-setup-${randomUUID()}`,
    protocolVersion: 5,
    clean: true,
    reconnectPeriod: 0,
    connectTimeout: 5000,
    manualConnect: true,
  });
  client.on('error', () => undefined);
  const attempt = new Promise((resolveConnection, rejectConnection) => {
    client.on('packetreceive', (packet) => {
      const reason = packet.reasonCode ?? packet.returnCode;
      if (packet.cmd === 'connack' && [4, 5, 134, 135].includes(reason)) {
        const error = new Error('The broker rejected test authentication.');
        error.authenticationCode = reason;
        rejectConnection(error);
      }
    });
    client.once('connect', () => resolveConnection(client));
    client.once('error', rejectConnection);
    client.once('close', () => rejectConnection(new Error('The MQTT test connection closed.')));
  });
  // Cancellation may happen before bounded() can attach its race to this promise.
  attempt.catch(() => undefined);
  client.connect();
  try {
    return await bounded(
      () => attempt,
      6000,
      () => client.end(true),
    );
  } catch (error) {
    client.end(true);
    throw error;
  }
}

const topic = (key, kind) => `growboss/nodes/${key}/${kind}`;
const publish = (client, name, payload) =>
  bounded(
    () => client.publishAsync(name, payload, { qos: 1, retain: false }),
    6000,
    () => client.end(true),
  );
const subscribe = (client, name) =>
  bounded(
    () => client.subscribeAsync(name, { qos: 1 }),
    6000,
    () => client.end(true),
  );
const close = (client) =>
  client
    ? bounded(
        () => client.endAsync(true),
        3000,
        () => client.end(true),
      )
    : Promise.resolve();
async function presence() {
  await publish(
    own,
    topic(nodeKey, 'status'),
    JSON.stringify({
      nodeId: nodeKey,
      status: 'ONLINE',
      firmwareVersion,
      uptimeSeconds: 10,
      capabilities: [
        'irrigation.moisture',
        'irrigation.water_level',
        'irrigation.pump',
        'lighting.light',
      ],
    }),
  );
}

async function cleanOwnFixture() {
  // Recover exact ownership after a lost POST response; requestId is random and never reused.
  const reserved = await db.firmwareBuild.findUnique({
    where: { requestId },
    include: { node: true },
  });
  if (!reserved) return;
  assert.equal(reserved.requestKind, 'PROVISION', 'Cleanup ownership mismatch.');
  assert.equal(reserved.node.displayName, displayName, 'Cleanup ownership mismatch.');
  assert.ok(
    reserved.node.firmwareVersion === null || reserved.node.firmwareVersion === firmwareVersion,
    'Cleanup refused: the QA node has been used by another client.',
  );
  if (nodeId) assert.equal(reserved.nodeId, nodeId, 'Cleanup ownership mismatch.');
  if (nodeKey) assert.equal(reserved.node.nodeKey, nodeKey, 'Cleanup ownership mismatch.');
  if (buildId) assert.equal(reserved.id, buildId, 'Cleanup ownership mismatch.');
  nodeId = reserved.nodeId;
  nodeKey = reserved.node.nodeKey;
  buildId = reserved.id;
  assert.match(nodeKey, /^GB-[A-F0-9]{16}$/);
  credentialPath = resolve(credentialsDirectory, nodeKey);
  printIdentity();
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${nodeId}))::text`;
    await tx.$queryRaw`SELECT id FROM "Node" WHERE id = ${nodeId}::uuid FOR UPDATE`;
    const node = await tx.node.findUnique({ where: { id: nodeId } });
    assert.equal(node?.nodeKey, nodeKey, 'Cleanup ownership mismatch.');
    assert.equal(node?.displayName, displayName, 'Cleanup ownership mismatch.');
    assert.ok(
      node?.firmwareVersion === null || node?.firmwareVersion === firmwareVersion,
      'Cleanup refused: the QA node has been used by another client.',
    );
    assert.equal(
      await tx.plant.count({ where: { nodeId } }),
      0,
      'QA node has a plant; cleanup refused.',
    );
    assert.equal(
      await tx.irrigationEvent.count({ where: { nodeId } }),
      0,
      'QA node has an irrigation event; cleanup refused.',
    );
    const builds = await tx.firmwareBuild.findMany({ where: { nodeId } });
    assert.equal(builds.length, 1, 'QA node has another build; cleanup refused.');
    assert.equal(builds[0].id, buildId, 'Cleanup ownership mismatch.');
    assert.equal(builds[0].requestId, requestId, 'Cleanup ownership mismatch.');
    await tx.sensorReading.deleteMany({ where: { nodeId } });
    await tx.device.deleteMany({ where: { nodeId } });
    await tx.lightState.deleteMany({ where: { nodeId } });
    await tx.auditEvent.deleteMany({ where: { nodeId } });
    await tx.firmwareBuild.deleteMany({ where: { id: buildId, nodeId, requestId } });
    const removed = await tx.node.deleteMany({ where: { id: nodeId, nodeKey, displayName } });
    assert.equal(removed.count, 1, 'Cleanup ownership mismatch.');
  });
  const metadata = await lstat(credentialPath).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (metadata) {
    assert.ok(metadata.isFile() && !metadata.isSymbolicLink(), 'Unsafe QA credential path.');
    await unlink(credentialPath);
  }
}

async function main() {
  try {
    await db.$connect();
    stage = 'provisioning';
    const first = await (await api('/nodes/provision', 'POST', fixture, 202)).json();
    nodeId = first.node.id;
    nodeKey = first.node.nodeKey;
    buildId = first.build.id;
    assert.match(nodeKey, /^GB-[A-F0-9]{16}$/);
    assert.equal(first.node.status, 'UNKNOWN');
    assert.equal(first.node.displayName, displayName);
    assert.deepEqual(first.node.hardware, hardware);
    assert.equal(first.build.nodeId, nodeId);
    printIdentity();
    const second = await (await api('/nodes/provision', 'POST', fixture, 202)).json();
    assert.equal(second.node.id, nodeId);
    assert.equal(second.node.nodeKey, nodeKey);
    assert.equal(second.build.id, buildId);
    assert.equal(await db.firmwareBuild.count({ where: { requestId } }), 1);
    assert.equal(await db.node.count({ where: { displayName } }), 1);

    stage = 'firmware_build';
    const ready = await waitFor(
      async () => {
        const build = await (await api(`/firmware-builds/${buildId}`)).json();
        assert.notEqual(build.status, 'FAILED', 'The actual firmware build failed.');
        return build.status === 'READY' ? build : null;
      },
      15 * 60 * 1000,
      5000,
    );
    assert.equal(ready.downloadUrl, `/firmware-builds/${buildId}/download`);
    stage = 'firmware_download';
    const archive = await api(ready.downloadUrl);
    assert.match(archive.headers.get('cache-control') ?? '', /\bno-store\b/i);
    assert.match(archive.headers.get('content-disposition') ?? '', /^attachment;.*\.zip"?$/i);
    assert.match(archive.headers.get('content-type') ?? '', /^application\/zip\b/i);
    const zip = Buffer.from(await archive.arrayBuffer());
    assert.ok(zip.length > 65536 && zip.length <= 32 * 1024 * 1024);
    assert.equal(zip.readUInt32LE(0), 0x04034b50, 'The download is not a ZIP archive.');
    console.log(JSON.stringify({ buildId, zipBytes: zip.length }));

    stage = 'private_node_credentials';
    credentialPath = resolve(credentialsDirectory, nodeKey);
    const metadata = await lstat(credentialPath);
    assert.ok(metadata.isFile() && !metadata.isSymbolicLink());
    assert.equal(metadata.mode & 0o777, 0o600);
    nodePassword = (await readFile(credentialPath, 'utf8')).trim();
    assert.match(nodePassword, /^[A-Za-z0-9_-]{16,256}$/);
    stage = 'node_mqtt_connection';
    own = await waitFor(
      async () => {
        try {
          return await connect(nodeKey, nodePassword);
        } catch {
          return null; // Broker credential reload can take a few seconds.
        }
      },
      20000,
      1000,
    );
    own.on('error', () => undefined);
    const clocks = [];
    const receivedForeign = [];
    own.on('message', (name, payload, packet) => {
      if (name === topic(deniedKey, 'config')) receivedForeign.push(name);
      if (name === topic(nodeKey, 'config')) {
        try {
          clocks.push({ data: JSON.parse(payload.toString('utf8')), packet });
        } catch {
          clocks.push({ data: null, packet });
        }
      }
    });
    stage = 'status_clock_and_discovery';
    const granted = await subscribe(own, topic(nodeKey, 'config'));
    assert.equal(granted[0].qos, 1);
    const statusSentAt = Date.now();
    await presence();
    const clock = await waitFor(() => clocks[0]);
    assert.equal(clock.packet.qos, 1);
    assert.equal(clock.packet.retain, false);
    const clockTime = Date.parse(clock.data?.timestamp);
    assert.ok(Number.isFinite(clockTime));
    assert.ok(clockTime >= statusSentAt - 1000 && Math.abs(Date.now() - clockTime) < 5000);
    const discovered = await waitFor(async () => {
      const result = await db.node.findUnique({
        where: { id: nodeId },
        include: { devices: true },
      });
      return result?.status === 'ONLINE' && result.devices.length === 2 ? result : null;
    });
    assert.equal(discovered.displayName, displayName);
    assert.equal(discovered.firmwareVersion, firmwareVersion);
    const pump = discovered.devices.find((device) => device.type === 'irrigation.pump');
    const light = discovered.devices.find((device) => device.type === 'lighting.light');
    assert.equal(pump?.enabled, false);
    assert.equal(pump?.metadata.calibrationMlPerSecond, 10);
    assert.equal(light?.enabled, false);

    stage = 'telemetry';
    const timestamp = new Date().toISOString();
    await publish(
      own,
      topic(nodeKey, 'telemetry'),
      JSON.stringify({
        nodeId: nodeKey,
        timestamp,
        readings: [
          { deviceId: 'soil-qa', measurement: 'soil_moisture', value: 47.3, unit: 'percent' },
          { deviceId: 'tank-qa', measurement: 'water_level', value: 82.1, unit: 'percent' },
        ],
      }),
    );
    await waitFor(
      async () =>
        (await db.sensorReading.count({ where: { nodeId, timestamp: new Date(timestamp) } })) === 2,
    );
    assert.equal(await db.device.count({ where: { nodeId } }), 4);
    assert.equal((await (await api(`/nodes/${nodeId}`)).json()).displayName, displayName);

    stage = 'scoped_write_acl';
    // Invalid payload and a random nonexistent key prevent discovery even if an ACL regresses.
    await assert.rejects(() => publish(own, topic(deniedKey, 'status'), '{}'));
    assert.equal(await db.node.count({ where: { nodeKey: deniedKey } }), 0);

    stage = 'scoped_read_acl';
    let deniedSubscription = false;
    try {
      const foreign = await subscribe(own, topic(deniedKey, 'config'));
      deniedSubscription = foreign.some((grant) => grant.qos >= 128);
    } catch {
      deniedSubscription = true;
    }
    if (!deniedSubscription) {
      // Mosquitto may grant SUBACK and apply its read ACL only when delivering messages.
      assert.ok(process.env.MQTT_USERNAME && process.env.MQTT_PASSWORD);
      backend = await connect(process.env.MQTT_USERNAME, process.env.MQTT_PASSWORD);
      backend.on('error', () => undefined);
      await publish(
        backend,
        topic(deniedKey, 'config'),
        JSON.stringify({ timestamp: new Date().toISOString() }),
      );
      const earlierClocks = clocks.length;
      await presence();
      await waitFor(() => clocks.length > earlierClocks);
      await sleep(750, undefined, { signal: controller.signal });
      assert.equal(receivedForeign.length, 0);
    }
    console.log(JSON.stringify({ nodeId, buildId, devices: 4, readings: 2 }));

    stage = 'node_removal';
    // Remove only this proven disposable identity, then verify preserved history
    // and that later live packets cannot bring its tombstone back into the UI.
    await api(`/nodes/${nodeId}`, 'DELETE', undefined, 204);
    await api(`/nodes/${nodeId}`, 'DELETE', undefined, 204);
    await api(`/nodes/${nodeId}`, 'GET', undefined, 404);
    await api(`/firmware-builds/${buildId}`, 'GET', undefined, 404);
    await api(`/firmware-builds/${buildId}/download`, 'GET', undefined, 404);
    assert.ok((await db.node.findUnique({ where: { id: nodeId } }))?.archivedAt);
    assert.equal(await db.sensorReading.count({ where: { nodeId } }), 2);
    assert.equal(await db.device.count({ where: { nodeId } }), 4);
    assert.equal(
      await lstat(credentialPath).catch((error) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      }),
      null,
    );
    stage = 'existing_session_after_removal';
    // An old session may stay connected after SIGHUP. Its queued QoS1 publish
    // must not keep the harness alive, and is not proof of authentication revoke.
    try {
      await presence();
    } catch {
      controller.signal.throwIfAborted();
    }
    stage = 'fresh_authentication_after_removal';
    assert.ok(process.env.MQTT_USERNAME && process.env.MQTT_PASSWORD);
    const revoked = await waitFor(
      async () => {
        // A fresh successful backend connection rules out mistaking a dead
        // broker or a network timeout for rejected node credentials.
        const control = await connect(process.env.MQTT_USERNAME, process.env.MQTT_PASSWORD);
        await close(control);
        try {
          const unexpected = await connect(nodeKey, nodePassword);
          await close(unexpected);
          return false;
        } catch (error) {
          if ([4, 5, 134, 135].includes(error.authenticationCode)) return error.authenticationCode;
          throw new Error('Fresh node authentication failed without an authentication rejection.');
        }
      },
      20000,
      1000,
    );
    assert.ok([4, 5, 134, 135].includes(revoked));
    nodePassword = '';
    assert.ok((await db.node.findUnique({ where: { id: nodeId } }))?.archivedAt);
    assert.equal(await db.sensorReading.count({ where: { nodeId } }), 2);
    assert.equal(await db.device.count({ where: { nodeId } }), 4);
    const visibleNodes = await (await api('/nodes')).json();
    assert.ok(!visibleNodes.some((node) => node.id === nodeId));
    console.log(
      JSON.stringify({
        nodeId,
        removal: 'archived',
        mqtt: 'revoked',
        mqttAuthReason: revoked,
        history: 'preserved',
      }),
    );
  } catch {
    failed = true;
    // Do not print raw MQTT/fetch/Prisma exceptions, payloads, passwords, or ZIP data.
    console.error(`Node setup integration failed at ${stage}.`);
  } finally {
    nodePassword = '';
    await Promise.allSettled([close(own), close(backend)]);
    try {
      await cleanOwnFixture();
    } catch {
      failed = true;
      console.error('Node setup integration cleanup failed or refused unsafe ownership.');
    }
    await db.$disconnect().catch(() => {
      failed = true;
      console.error('Node setup integration database disconnect failed.');
    });
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    if (failed) process.exitCode = 1;
  }
}

void main();
