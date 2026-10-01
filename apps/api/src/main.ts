import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApplication } from './bootstrap';
import { ConfigService } from './infrastructure/config.service';
import { StructuredLogger } from './common/logging';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  configureApplication(app);
  const port = app.get(ConfigService).value.apiPort;
  await app.listen(port, '0.0.0.0');
  app.get(StructuredLogger).event('info', 'core', 'api.started', { port });
}
void bootstrap().catch((error: unknown) => {
  process.stderr.write(
    `${JSON.stringify({ timestamp: new Date().toISOString(), level: 'error', service: 'growboss-api', module: 'core', event: 'startup.failed', error: error instanceof Error ? error.name : 'UnknownError' })}\n`,
  );
  process.exitCode = 1;
});
