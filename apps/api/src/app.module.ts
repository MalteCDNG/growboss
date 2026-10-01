import { Module } from '@nestjs/common';
import { InfrastructureModule } from './infrastructure/infrastructure.module';
import { CoreModule } from './modules/core/core.module';
import { IrrigationModule } from './modules/irrigation/irrigation.module';
import { LightingModule } from './modules/lighting/lighting.module';
import { SystemController } from './system.controller';
import { ProvisioningModule } from './modules/provisioning/provisioning.module';
import { MonitoringModule } from './modules/monitoring/monitoring.module';
@Module({
  imports: [
    InfrastructureModule,
    CoreModule,
    IrrigationModule,
    LightingModule,
    ProvisioningModule,
    MonitoringModule,
  ],
  controllers: [SystemController],
})
export class AppModule {}
