import { Module } from '@nestjs/common';
import { LightingService } from './application/lighting.service';
import { LightingController } from './api/lighting.controller';
@Module({
  providers: [LightingService],
  controllers: [LightingController],
  exports: [LightingService],
})
export class LightingModule {}
