import { Module } from '@nestjs/common';
import { CoreService } from './application/core.service';
import { CoreController } from './api/core.controller';
import { IngestionService } from './infrastructure/ingestion.service';
import { IrrigationModule } from '../irrigation/irrigation.module';
import { LightingModule } from '../lighting/lighting.module';
import { OnboardingService } from './application/onboarding.service';
import { OnboardingController } from './api/onboarding.controller';
@Module({
  imports: [IrrigationModule, LightingModule],
  providers: [CoreService, IngestionService, OnboardingService],
  controllers: [CoreController, OnboardingController],
  exports: [CoreService],
})
export class CoreModule {}
