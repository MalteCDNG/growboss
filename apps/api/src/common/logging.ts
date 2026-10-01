import { Injectable, LoggerService } from '@nestjs/common';

@Injectable()
export class StructuredLogger implements LoggerService {
  event(
    level: 'info' | 'warn' | 'error',
    module: string,
    event: string,
    details: Record<string, unknown> = {},
  ): void {
    const record = {
      timestamp: new Date().toISOString(),
      level,
      service: 'growboss-api',
      module,
      event,
      ...details,
    };
    process.stdout.write(`${JSON.stringify(record)}\n`);
  }
  log(message: unknown, context?: string): void {
    this.event('info', context ?? 'core', 'log', { message });
  }
  warn(message: unknown, context?: string): void {
    this.event('warn', context ?? 'core', 'log', { message });
  }
  error(message: unknown, trace?: string, context?: string): void {
    this.event('error', context ?? 'core', 'log', { message, ...(trace ? { trace } : {}) });
  }
  debug(): void {}
  verbose(): void {}
}
