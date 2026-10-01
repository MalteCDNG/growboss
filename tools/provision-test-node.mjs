import { writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../infrastructure/mosquitto/nodes/', import.meta.url));
const key = process.env.INTEGRATION_NODE_KEY ?? 'GB-TEST';
if (!/^[A-Za-z0-9_-]{1,64}$/.test(key) || key === process.env.SIMULATOR_NODE_KEY) {
  throw new Error('Choose a valid dedicated integration key distinct from the simulator.');
}
const password = process.env.TEST_NODE_PASSWORD ?? process.env.MQTT_NODE_PASSWORD;
if (!password || /[\r\n]/.test(password))
  throw new Error('A single-line test node password is required.');
const destination = `${directory}${key}`;
if (existsSync(destination)) {
  console.log(`Kept existing private test node ${key}.`);
} else {
  writeFileSync(destination, `${password}\n`, { flag: 'wx', mode: 0o600 });
  console.log(`Provisioned private test node ${key}; restart the MQTT broker to load its ACL.`);
}
