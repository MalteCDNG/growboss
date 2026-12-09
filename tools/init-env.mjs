import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';

const destination = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(destination)) {
  const existing = readFileSync(destination, 'utf8');
  const configured = existing.match(/^FIRMWARE_BUILDER_TOKEN=(.*)$/m)?.[1];
  if (!configured || configured.length < 32 || configured.startsWith('CHANGE_ME')) {
    const tokenLine = `FIRMWARE_BUILDER_TOKEN=${randomBytes(32).toString('hex')}`;
    const updated =
      configured === undefined
        ? `${existing.trimEnd()}\n${tokenLine}\n`
        : existing.replace(/^FIRMWARE_BUILDER_TOKEN=.*$/m, () => tokenLine);
    writeFileSync(destination, updated, { mode: 0o600 });
    chmodSync(destination, 0o600);
    console.log('Kept existing configuration and added a private firmware-builder token.');
  } else console.log('.env already exists; kept existing configuration.');
} else {
  const template = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  const replacements = new Map();
  const value = template.replace(/CHANGE_ME_[A-Z_]+/g, (key) => {
    if (!replacements.has(key)) replacements.set(key, randomBytes(24).toString('hex'));
    return replacements.get(key);
  });
  writeFileSync(destination, value, { flag: 'wx', mode: 0o600 });
  console.log('Created .env with random local credentials.');
}

// Keep subsequent "docker compose up" and upgrades on the same Pi configuration.
if (process.argv.includes('--raspberry-pi')) {
  const contents = readFileSync(destination, 'utf8');
  const files = parseEnv(contents).COMPOSE_FILE;
  const piFiles = 'docker-compose.yml:docker-compose.pi.yml';
  if (files !== piFiles) {
    if (files && files !== 'docker-compose.yml') {
      throw new Error(`Pi installation requires COMPOSE_FILE=${piFiles} in .env.`);
    }
    if (files !== undefined) {
      const updated = contents.replace(
        /^[ \t]*(?:export[ \t]+)?COMPOSE_FILE[ \t]*=.*$/gm,
        `COMPOSE_FILE=${piFiles}`,
      );
      writeFileSync(destination, updated, { mode: 0o600 });
    } else {
      appendFileSync(destination, `\nCOMPOSE_FILE=${piFiles}\n`);
    }
  }
}
