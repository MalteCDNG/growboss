import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { SwaggerModule } from '@nestjs/swagger';
import { json, Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import { ConfigService } from './infrastructure/config.service';
import { MetricsService } from './infrastructure/metrics.service';
import { StructuredLogger } from './common/logging';
import { ErrorFilter } from './common/errors';
import { createOpenApiDocument } from './common/openapi';

export function configureApplication(app: INestApplication): void {
  const config = app.get(ConfigService).value;
  const metrics = app.get(MetricsService);
  app.useLogger(app.get(StructuredLogger));
  app.useGlobalFilters(new ErrorFilter(app.get(StructuredLogger)));
  app.use(helmet());
  app.use(json({ limit: '32kb' }));
  app.enableCors({
    origin: config.corsOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: false,
  });
  const requests = new Map<string, { count: number; resetAt: number }>();
  app.use((request: Request, response: Response, next: NextFunction) => {
    const started = process.hrtime.bigint();
    response.once('finish', () => {
      const route = String((request.route as { path?: string } | undefined)?.path ?? '/unmatched');
      metrics.requests.inc({ method: request.method, route, status: String(response.statusCode) });
      metrics.duration.observe(
        { method: request.method, route },
        Number(process.hrtime.bigint() - started) / 1e9,
      );
    });
    if (request.path === '/health' || request.path === '/metrics' || request.method === 'OPTIONS')
      return next();
    const isRead = request.method === 'GET' || request.method === 'HEAD';
    const key = `${request.ip ?? 'unknown'}:${isRead ? 'read' : 'write'}`;
    const now = Date.now();
    let bucket = requests.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + 60000 };
      requests.set(key, bucket);
    }
    if (++bucket.count > (isRead ? 600 : 60)) {
      response.setHeader('Retry-After', Math.ceil((bucket.resetAt - now) / 1000));
      response.status(429).json({
        error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests. Retry shortly.' },
      });
      return;
    }
    if (requests.size > 10000)
      for (const [ip, entry] of requests) if (entry.resetAt <= now) requests.delete(ip);
    next();
  });
  const document = createOpenApiDocument(app);
  SwaggerModule.setup('docs', app, document);
  app.enableShutdownHooks();
}
