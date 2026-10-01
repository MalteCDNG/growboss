import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { HostAgentService } from '../src/modules/provisioning/host-agent.service';

const token = 'a'.repeat(64);
const credentials = {
  ssid: 'Growboss-Test',
  password: 'private-hotspot-test-password',
  address: '192.168.50.1',
};
const status = {
  available: true,
  active: true,
  ssid: credentials.ssid,
  address: credentials.address,
  message: null,
};
let directory: string | undefined;
let server: Server | undefined;
afterEach(async () => {
  if (server)
    await new Promise<void>((resolve, reject) =>
      server!.close((error) => (error ? reject(error) : resolve())),
    );
  server = undefined;
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});
async function paths() {
  // Keep Unix socket names below macOS's sockaddr_un path limit.
  const temporaryRoot = process.platform === 'darwin' ? '/private/tmp' : tmpdir();
  directory = await mkdtemp(join(temporaryRoot, 'gb-host-'));
  vi.stubEnv('HOST_AGENT_SOCKET', join(directory, 'agent.sock'));
  vi.stubEnv('HOST_AGENT_TOKEN_FILE', join(directory, 'token'));
}
async function fixture(
  handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
) {
  await paths();
  await writeFile(join(directory!, 'token'), `${token}\n`, { mode: 0o600 });
  server = createServer((request, response) => {
    void handler(request, response);
  });
  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject);
    server!.listen(join(directory!, 'agent.sock'), resolve);
  });
  return new HostAgentService();
}
function reply(response: ServerResponse, body: unknown, code = 200) {
  response.writeHead(code, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}
describe('Private Unix-Socket-Grenze zum optionalen Raspberry-Pi-Dienst', () => {
  it('liefert ohne Token oder Dienst nur einen öffentlichen Hinweis und schlägt intern mit503 fehl', async () => {
    await paths();
    const service = new HostAgentService();
    expect(await service.getStatus()).toMatchObject({
      available: false,
      active: false,
      ssid: null,
      address: null,
    });
    await expect(service.getCredentials()).rejects.toMatchObject({
      code: 'HOST_AGENT_UNAVAILABLE',
      status: 503,
    });
    await writeFile(join(directory!, 'token'), token, { mode: 0o600 });
    await expect(
      service.configure({ ssid: 'Test', password: 'private-password' }),
    ).rejects.toMatchObject({ code: 'HOST_AGENT_UNAVAILABLE', status: 503 });
    const publicStatus = await service.getStatus();
    expect(JSON.stringify(publicStatus)).not.toContain(token);
    expect(JSON.stringify(publicStatus)).not.toContain('private-password');
  });
  it('authentifiziert jeden echten Socketrequest und trennt öffentlichen Status von privaten Credentialmethoden', async () => {
    const calls: Array<{
      path: string | undefined;
      method: string | undefined;
      authorization: string | undefined;
      body: unknown;
    }> = [];
    const service = await fixture(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const text = Buffer.concat(chunks).toString('utf8');
      calls.push({
        path: request.url,
        method: request.method,
        authorization: request.headers.authorization,
        body: text ? JSON.parse(text) : null,
      });
      reply(response, request.url === '/status' ? status : credentials);
    });
    const publicStatus = await service.getStatus();
    expect(publicStatus).toEqual(status);
    expect(publicStatus).not.toHaveProperty('password');
    expect(JSON.stringify(publicStatus)).not.toContain(token);
    expect(
      await service.configure({ ssid: credentials.ssid, password: credentials.password }),
    ).toEqual(credentials);
    expect(await service.getCredentials()).toEqual(credentials);
    expect(calls.map((call) => [call.path, call.method])).toEqual([
      ['/status', 'GET'],
      ['/hotspot', 'POST'],
      ['/hotspot/credentials', 'GET'],
    ]);
    expect(calls.every((call) => call.authorization === `Bearer ${token}`)).toBe(true);
    expect(calls[1]?.body).toEqual({ ssid: credentials.ssid, password: credentials.password });
  });
  it('verwirft zusätzliche geheime Statusfelder und zeigt keine privaten Daten als Fallback an', async () => {
    const service = await fixture((_request, response) =>
      reply(response, { ...status, password: credentials.password, token }),
    );
    const publicStatus = await service.getStatus();
    expect(publicStatus.available).toBe(false);
    expect(JSON.stringify(publicStatus)).not.toContain(credentials.password);
    expect(JSON.stringify(publicStatus)).not.toContain(token);
  });
  it('begrenzt Antworten auf8KiB und behandelt ungültiges JSON als Dienstfehler', async () => {
    let oversized = true;
    const service = await fixture((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(oversized ? JSON.stringify({ password: 'x'.repeat(9000) }) : 'not valid JSON');
    });
    await expect(service.getCredentials()).rejects.toMatchObject({
      code: 'HOST_AGENT_UNAVAILABLE',
      status: 503,
    });
    oversized = false;
    await expect(service.getCredentials()).rejects.toMatchObject({
      code: 'HOST_AGENT_UNAVAILABLE',
      status: 503,
    });
  });
  it('verwirft vorzeitig abgebrochene Antworten und kann danach wieder verbinden', async () => {
    let truncated = true;
    const service = await fixture((_request, response) => {
      if (truncated) {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.write('{"password":');
        setImmediate(() => response.destroy());
      } else reply(response, credentials);
    });
    await expect(service.getCredentials()).rejects.toMatchObject({
      code: 'HOST_AGENT_UNAVAILABLE',
      status: 503,
    });
    truncated = false;
    expect(await service.getCredentials()).toEqual(credentials);
  });
  it('veröffentlicht keine beliebigen Fehlertexte eines fehlerhaften Hostdienstes', async () => {
    const service = await fixture((_request, response) =>
      reply(
        response,
        { error: { message: `Unexpected secret: ${credentials.password} ${token}` } },
        503,
      ),
    );
    await expect(service.getCredentials()).rejects.toMatchObject({
      code: 'HOTSPOT_UNAVAILABLE',
      status: 503,
      message: 'Der Hotspot konnte nicht konfiguriert werden.',
    });
  });
  it('behandelt ungültige oder erweiterte private Credentialantworten als503 statt als Clienteingabefehler', async () => {
    let body: unknown = { ...credentials, extra: 'unexpected' };
    const service = await fixture((_request, response) => reply(response, body));
    await expect(service.getCredentials()).rejects.toMatchObject({
      code: 'HOST_AGENT_UNAVAILABLE',
      status: 503,
    });
    body = { ...credentials, address: 'invalid IP' };
    await expect(
      service.configure({ ssid: credentials.ssid, password: credentials.password }),
    ).rejects.toMatchObject({ code: 'HOST_AGENT_UNAVAILABLE', status: 503 });
    body = { ...credentials, password: 'x'.repeat(64) };
    await expect(service.getCredentials()).rejects.toMatchObject({
      code: 'HOST_AGENT_UNAVAILABLE',
      status: 503,
    });
    body = { ...credentials, ssid: 'ä'.repeat(17) };
    await expect(service.getCredentials()).rejects.toMatchObject({
      code: 'HOST_AGENT_UNAVAILABLE',
      status: 503,
    });
  });
});
