import { Module } from '@nestjs/common';
import { ContainerMonitorController } from './container-monitor.controller';
import { ContainerMonitorService } from './container-monitor.service';
@Module({ controllers: [ContainerMonitorController], providers: [ContainerMonitorService] })
export class MonitoringModule {}
