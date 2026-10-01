import { Injectable } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { z } from 'zod';
import { hotspotConfigurationSchema, type HotspotStatus } from '@growboss/contracts';
import { DomainError } from '../irrigation/domain/safety';

const statusSchema = z
  .object({
    available: z.boolean(),
    active: z.boolean(),
    ssid: z.string().nullable(),
    address: z.string().nullable(),
    message: z.string().nullable(),
  })
  .strict();
const credentialsSchema = hotspotConfigurationSchema
  .extend({
    address: z.string().ip({ version: 'v4' }),
  })
  .strict();

@Injectable()
export class HostAgentService {
  private async call(path: string, input?: unknown): Promise<unknown> {
    const socketPath = process.env.HOST_AGENT_SOCKET ?? '/run/growboss-host/agent.sock';
    const tokenPath = process.env.HOST_AGENT_TOKEN_FILE ?? '/run/growboss-host/token';
    let token: string;
    try {
      token = (await readFile(tokenPath, 'utf8')).trim();
      if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid host token');
    } catch {
      throw new DomainError(
        'HOST_AGENT_UNAVAILABLE',
        'Der Raspberry-Pi-Dienst ist nicht verbunden.',
        503,
      );
    }
    return new Promise((resolve, reject) => {
      const unavailable = () =>
        reject(
          new DomainError(
            'HOST_AGENT_UNAVAILABLE',
            'Der Raspberry-Pi-Dienst ist nicht erreichbar.',
            503,
          ),
        );
      const body = input === undefined ? null : JSON.stringify(input);
      const req = request(
        {
          socketPath,
          path,
          method: body === null ? 'GET' : 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            ...(body === null ? {} : { 'Content-Length': Buffer.byteLength(body) }),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          let length = 0;
          response.on('data', (chunk: Buffer) => {
            length += chunk.length;
            if (length > 8192) {
              unavailable();
              // Reject explicitly before closing: passing an Error to destroy can
              // emit it on an already completed request's detached socket.
              response.destroy();
              req.destroy();
            } else chunks.push(chunk);
          });
          response.on('end', () => {
            try {
              const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              if (response.statusCode !== 200) {
                reject(
                  new DomainError(
                    'HOTSPOT_UNAVAILABLE',
                    'Der Hotspot konnte nicht konfiguriert werden.',
                    503,
                  ),
                );
              } else resolve(value);
            } catch {
              reject(
                new DomainError(
                  'HOST_AGENT_UNAVAILABLE',
                  'Der Raspberry-Pi-Dienst hat ungültige Daten geliefert.',
                  503,
                ),
              );
            }
          });
          response.on('error', unavailable);
        },
      );
      req.setTimeout(body === null ? 10000 : 40000, () => {
        unavailable();
        req.destroy();
      });
      req.on('error', unavailable);
      if (body !== null) req.write(body);
      req.end();
    });
  }

  async getStatus(): Promise<HotspotStatus> {
    try {
      return statusSchema.parse(await this.call('/status'));
    } catch {
      return {
        available: false,
        active: false,
        ssid: null,
        address: null,
        message:
          'Der Raspberry-Pi-Dienst ist nicht verbunden. Auf dem Pi einmalig den Host-Dienst installieren.',
      };
    }
  }

  async configure(input: { ssid: string; password: string }) {
    return this.parseCredentials(await this.call('/hotspot', input));
  }

  async getCredentials() {
    return this.parseCredentials(await this.call('/hotspot/credentials'));
  }

  private parseCredentials(value: unknown) {
    const credentials = credentialsSchema.safeParse(value);
    if (!credentials.success)
      throw new DomainError(
        'HOST_AGENT_UNAVAILABLE',
        'Der Raspberry-Pi-Dienst hat ungültige Daten geliefert.',
        503,
      );
    return credentials.data;
  }
}
