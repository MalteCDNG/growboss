import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { defaultNodeHardware } from '@growboss/contracts';
import { FirmwareBuilderService } from '../src/modules/provisioning/firmware-builder.service';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
function fixture() {
  vi.stubEnv('FIRMWARE_BUILDER_URL', 'http://builder.test:3012');
  vi.stubEnv('FIRMWARE_BUILDER_TOKEN', 'private-builder-token');
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  return { service: new FirmwareBuilderService(), fetchMock };
}
describe('Interner authentifizierter Firmware-Builder', () => {
  it('entfernt private Artefakte authentifiziert und hält Cleanupfehler generisch', async () => {
    const f = fixture();
    const id = randomUUID();
    f.fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await f.service.remove(id);
    const [url, options] = f.fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(`http://builder.test:3012/builds/${id}`);
    expect(options.method).toBe('DELETE');
    expect(options.headers.Authorization).toBe('Bearer private-builder-token');
    f.fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ errorMessage: 'private credential details' }), { status: 409 }),
    );
    await expect(f.service.remove(id)).rejects.toMatchObject({
      code: 'FIRMWARE_CLEANUP_UNAVAILABLE',
      message: 'The private firmware archive could not be removed.',
    });
  });
  it('sendet vollständige Hardware und Zugangsdaten nur über den internen Bearer-Request', async () => {
    const f = fixture();
    const id = randomUUID();
    f.fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ id, status: 'QUEUED' }), { status: 202 }),
    );
    const payload = {
      id,
      board: 'esp32' as const,
      nodeKey: 'GB-PRIVATE',
      displayName: 'Tomaten',
      wifi: { ssid: 'WLAN', password: 'private-wifi' },
      mqtt: {
        host: 'growboss.local',
        port: 1883,
        username: 'GB-PRIVATE',
        password: 'private-node',
      },
      hardware: defaultNodeHardware('esp32', true),
    };
    expect(await f.service.dispatch(payload)).toEqual({ id, status: 'QUEUED' });
    const [url, options] = f.fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('http://builder.test:3012/builds');
    expect(options.headers.Authorization).toBe('Bearer private-builder-token');
    expect(JSON.parse(options.body)).toEqual(payload);
  });
  it('liefert bei Netzwerkfehlern keine URL, Tokens oder übermittelte Geheimnisse', async () => {
    const f = fixture();
    f.fetchMock.mockRejectedValue(new Error('private-builder-token private-wifi'));
    await expect(f.service.status(randomUUID())).rejects.toMatchObject({
      code: 'FIRMWARE_BUILDER_UNAVAILABLE',
      message: 'The firmware builder is unavailable.',
    });
    expect((await f.service.availability()).available).toBe(false);
  });
  it('prüft die Buildidentität und behandelt verschwundene Jobs als verloren', async () => {
    const f = fixture();
    f.fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: randomUUID(), status: 'READY' })),
    );
    await expect(f.service.status(randomUUID())).rejects.toMatchObject({
      code: 'FIRMWARE_BUILDER_INVALID_RESPONSE',
    });
    f.fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }));
    await expect(f.service.status(randomUUID())).rejects.toMatchObject({
      code: 'FIRMWARE_BUILD_LOST',
    });
  });
  it('liefert nur ein gültiges ZIP und weist textuelle Fehlerantworten zurück', async () => {
    const f = fixture();
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]);
    f.fetchMock.mockResolvedValueOnce(new Response(bytes));
    expect(await f.service.download(randomUUID())).toEqual(Buffer.from(bytes));
    f.fetchMock.mockResolvedValueOnce(new Response('private-wifi-password in unexpected response'));
    await expect(f.service.download(randomUUID())).rejects.toMatchObject({
      code: 'FIRMWARE_DOWNLOAD_UNAVAILABLE',
      message: 'The firmware archive could not be downloaded safely.',
    });
  });
});
