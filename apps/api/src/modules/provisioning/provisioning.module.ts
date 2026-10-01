import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module';
import { ProvisioningController } from './provisioning.controller';
import { ProvisioningService } from './provisioning.service';
import { FirmwareBuilderService } from './firmware-builder.service';
import { NodeCredentialsService } from './node-credentials.service';
import { HostAgentService } from './host-agent.service';
@Module({
  imports: [CoreModule],
  providers: [
    ProvisioningService,
    FirmwareBuilderService,
    NodeCredentialsService,
    HostAgentService,
  ],
  controllers: [ProvisioningController],
})
export class ProvisioningModule {}
