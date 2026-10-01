import { Injectable } from '@nestjs/common';
import { Board, NodeHardware } from '@growboss/contracts';
import { z } from 'zod';
import { DomainError } from '../irrigation/domain/safety';

export interface FirmwareBuildPayload {
  id: string;
  board: Board;
  nodeKey: string;
  displayName: string;
  wifi: { ssid: string; password: string };
  mqtt: { host: string; port: number; username: string; password: string };
  hardware: NodeHardware;
}
const builderStateSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(['QUEUED', 'BUILDING', 'READY', 'FAILED']),
  errorMessage: z.string().nullable().optional(),
});
export type BuilderState = z.infer<typeof builderStateSchema>;

@Injectable()
export class FirmwareBuilderService {
  private readonly url = process.env.FIRMWARE_BUILDER_URL;
  private readonly token = process.env.FIRMWARE_BUILDER_TOKEN;
  private async request(
    path: string,
    options: RequestInit = {},
    timeout = 5000,
  ): Promise<Response> {
    if (!this.url || !this.token)
      throw new DomainError(
        'FIRMWARE_BUILDER_UNAVAILABLE',
        'The firmware builder is not configured.',
        503,
      );
    try {
      return await fetch(new URL(path, this.url), {
        ...options,
        headers: { Authorization: `Bearer ${this.token}`, ...options.headers },
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new DomainError(
        'FIRMWARE_BUILDER_UNAVAILABLE',
        'The firmware builder is unavailable.',
        503,
      );
    }
  }
  async availability(): Promise<{ available: boolean; message: string | null }> {
    try {
      const response = await this.request('/health', {}, 3000);
      return {
        available: response.ok,
        message: response.ok ? null : 'Der Firmware-Builder ist derzeit nicht bereit.',
      };
    } catch {
      return {
        available: false,
        message: 'Der Firmware-Builder ist nicht erreichbar oder nicht eingerichtet.',
      };
    }
  }
  async dispatch(payload: FirmwareBuildPayload): Promise<BuilderState> {
    const response = await this.request(
      '/builds',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      10000,
    );
    if (!response.ok)
      throw new DomainError(
        'FIRMWARE_BUILD_DISPATCH_FAILED',
        'The firmware build could not be submitted.',
        503,
      );
    return this.parseState(payload.id, response);
  }
  async status(id: string): Promise<BuilderState> {
    const response = await this.request(`/builds/${id}`);
    if (response.status === 404)
      throw new DomainError(
        'FIRMWARE_BUILD_LOST',
        'The firmware builder no longer knows this build.',
        409,
      );
    if (!response.ok)
      throw new DomainError(
        'FIRMWARE_BUILDER_UNAVAILABLE',
        'The firmware builder is unavailable.',
        503,
      );
    return this.parseState(id, response);
  }
  private async parseState(id: string, response: Response): Promise<BuilderState> {
    try {
      const state = builderStateSchema.parse(await response.json());
      if (state.id !== id) throw new Error('Build identity mismatch');
      return state;
    } catch {
      throw new DomainError(
        'FIRMWARE_BUILDER_INVALID_RESPONSE',
        'The firmware builder returned an invalid state.',
        503,
      );
    }
  }
  async download(id: string): Promise<Buffer> {
    const response = await this.request(`/builds/${id}/download`, {}, 30000);
    if (!response.ok || !response.body)
      throw new DomainError(
        'FIRMWARE_DOWNLOAD_UNAVAILABLE',
        'The firmware archive is unavailable.',
        503,
      );
    const maximum = 32 * 1024 * 1024;
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let bytes = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.length;
        if (bytes > maximum) throw new Error('Archive too large');
        chunks.push(Buffer.from(chunk.value));
      }
      const archive = Buffer.concat(chunks);
      if (archive.length < 4 || archive.readUInt32LE(0) !== 0x04034b50)
        throw new Error('Invalid ZIP');
      return archive;
    } catch {
      await reader.cancel().catch(() => undefined);
      throw new DomainError(
        'FIRMWARE_DOWNLOAD_UNAVAILABLE',
        'The firmware archive could not be downloaded safely.',
        503,
      );
    } finally {
      reader.releaseLock();
    }
  }
  async remove(id: string): Promise<void> {
    const response = await this.request(`/builds/${id}`, { method: 'DELETE' });
    if (response.status !== 204)
      throw new DomainError(
        'FIRMWARE_CLEANUP_UNAVAILABLE',
        'The private firmware archive could not be removed.',
        503,
      );
  }
}
