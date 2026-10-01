import { Module } from '@nestjs/common';
import { IrrigationService } from './application/irrigation.service';
import { AutomationService } from './application/automation.service';
import { IrrigationController } from './api/irrigation.controller';
@Module({
  providers: [IrrigationService, AutomationService],
  controllers: [IrrigationController],
  exports: [IrrigationService, AutomationService],
})
export class IrrigationModule {}
