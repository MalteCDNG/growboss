import { Inject, Injectable } from '@nestjs/common';
import { containerMonitorSchema, type ContainerMonitor } from '@growboss/contracts';
import { ConfigService } from '../../infrastructure/config.service';

@Injectable()
export class ContainerMonitorService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async status(): Promise<ContainerMonitor> {
    const base = this.config.value.containerMonitorUrl;
    const unavailable = (reason: 'not_configured' | 'unreachable'): ContainerMonitor => ({
      available: false,
      reason,
      checkedAt: new Date().toISOString(),
      containers: [],
    });
    if (!base) return unavailable('not_configured');
    try {
      const response = await fetch(new URL('/containers', base), {
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
      if (!response.ok || !response.body) return unavailable('unreachable');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.byteLength;
          if (size > 65536) {
            await reader.cancel();
            return unavailable('unreachable');
          }
          chunks.push(part.value);
        }
      } finally {
        reader.releaseLock();
      }
      const result = containerMonitorSchema.parse(
        JSON.parse(Buffer.concat(chunks).toString('utf8')),
      );
      const age = Date.now() - Date.parse(result.checkedAt);
      if (
        !result.available ||
        result.reason !== null ||
        age > 30000 ||
        age < -5000 ||
        new Set(result.containers.map((container) => container.service)).size !==
          result.containers.length
      )
        return unavailable('unreachable');
      return result;
    } catch {
      return unavailable('unreachable');
    }
  }
}
