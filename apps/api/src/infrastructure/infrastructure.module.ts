import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { ConfigService } from './config.service';
import { MetricsService } from './metrics.service';
import { RealtimeService } from './realtime.service';
import { MqttService } from './mqtt.service';
import { StructuredLogger } from '../common/logging';

const providers = [
  PrismaService,
  ConfigService,
  MetricsService,
  RealtimeService,
  MqttService,
  StructuredLogger,
];
@Global()
@Module({ providers, exports: providers })
export class InfrastructureModule {}
