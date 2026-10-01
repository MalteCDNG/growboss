import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeCredentialsService } from '../src/modules/provisioning/node-credentials.service';

let directory: string | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});
async function fixture() {
  directory = await mkdtemp(join(tmpdir(), 'growboss-credentials-'));
  vi.stubEnv('NODE_CREDENTIALS_DIR', directory);
  return new NodeCredentialsService();
}
describe('Private MQTT-Zugangsdaten je Node', () => {
  it('widerruft atomar mit privater Quarantäne und stellt bei Rollback exakt dieselbe Datei wieder her', async () => {
    const service = await fixture();
    const password = await service.create('GB-REVOKE');
    const lease = await service.revoke('GB-REVOKE');
    expect(lease).not.toBeNull();
    expect(
      (await readdir(directory!)).every((name) => name.startsWith('.GB-REVOKE.revoked-')),
    ).toBe(true);
    await expect(service.read('GB-REVOKE')).rejects.toMatchObject({ code: 'NODE_NOT_MANAGED' });
    await lease!.rollback();
    expect(await service.read('GB-REVOKE')).toBe(password);
    expect((await stat(join(directory!, 'GB-REVOKE'))).mode & 0o777).toBe(0o600);
    const revoked = await service.revoke('GB-REVOKE');
    await revoked!.commit();
    expect(await readdir(directory!)).toEqual([]);
    expect(await service.revoke('GB-REVOKE')).toBeNull();
  });
  it('speichert atomar nur die private 0600-Datei und bewahrt bestehende Zugangsdaten', async () => {
    const service = await fixture();
    const password = await service.create('GB-PRIVATE-TEST');
    expect(password.length).toBeGreaterThanOrEqual(32);
    const file = join(directory!, 'GB-PRIVATE-TEST');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await readFile(file, 'utf8')).trim()).toBe(password);
    expect(await service.read('GB-PRIVATE-TEST')).toBe(password);
    await expect(service.create('GB-PRIVATE-TEST')).rejects.toMatchObject({
      code: 'NODE_CREDENTIALS_UNAVAILABLE',
    });
    expect(await service.read('GB-PRIVATE-TEST')).toBe(password);
    expect(await readdir(directory!)).toEqual(['GB-PRIVATE-TEST']);
  });
  it('lehnt fremde Pfade, unbekannte Nodes und symbolische Credentiallinks ab', async () => {
    const service = await fixture();
    await expect(service.read('../secret')).rejects.toHaveProperty('name', 'ZodError');
    await expect(service.read('GB-MISSING')).rejects.toMatchObject({ code: 'NODE_NOT_MANAGED' });
    await service.create('GB-PRIVATE-TEST');
    await symlink(join(directory!, 'GB-PRIVATE-TEST'), join(directory!, 'GB-LINK'));
    await expect(service.read('GB-LINK')).rejects.toMatchObject({ code: 'NODE_NOT_MANAGED' });
  });
});
