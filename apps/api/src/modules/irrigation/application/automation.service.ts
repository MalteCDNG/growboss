import { Inject, Injectable } from '@nestjs/common';
import {
  automationActionSchema,
  automationConditionSchema,
  createAutomationRuleSchema,
  updateAutomationRuleSchema,
  Telemetry,
} from '@growboss/contracts';
import { resolvePlantProfile } from '../../../infrastructure/plant-profiles';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/prisma.service';
import { ConfigService } from '../../../infrastructure/config.service';
import { StructuredLogger } from '../../../common/logging';
import { automationMatches, DomainError } from '../domain/safety';
import { IrrigationService } from './irrigation.service';

@Injectable()
export class AutomationService {
  private readonly activeNodes = new Set<string>();
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(IrrigationService) private readonly irrigation: IrrigationService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(StructuredLogger) private readonly logger: StructuredLogger,
  ) {}
  async listRules(plantId: string) {
    await this.requirePlant(plantId);
    return this.db.automationRule.findMany({ where: { plantId }, orderBy: { createdAt: 'asc' } });
  }
  private async requirePlant(plantId: string) {
    const plant = await this.db.plant.findUnique({ where: { id: plantId } });
    if (!plant || plant.archivedAt)
      throw new DomainError('PLANT_NOT_FOUND', 'The plant was not found.', 404);
    return plant;
  }
  async createRule(plantId: string, input: unknown) {
    const plant = await this.requirePlant(plantId);
    const value = createAutomationRuleSchema.parse(input);
    if (
      value.action.amountMl >
      (await resolvePlantProfile(this.db, plant.profileKey)).irrigation.limits.maxPerCycleMl
    )
      throw new DomainError(
        'IRRIGATION_LIMIT_EXCEEDED',
        'The rule amount exceeds the plant profile limit.',
        400,
      );
    return this.db.automationRule.create({
      data: {
        ...value,
        plantId,
        condition: value.condition as Prisma.InputJsonObject,
        action: value.action as Prisma.InputJsonObject,
      },
    });
  }
  async updateRule(id: string, input: unknown) {
    const value = updateAutomationRuleSchema.parse(input);
    const existing = await this.db.automationRule.findUnique({
      where: { id },
      include: { plant: true },
    });
    if (!existing)
      throw new DomainError('RULE_NOT_FOUND', 'The automation rule was not found.', 404);
    const full = createAutomationRuleSchema.parse({
      module: existing.module,
      name: existing.name,
      enabled: existing.enabled,
      condition: existing.condition,
      action: existing.action,
      cooldownSeconds: existing.cooldownSeconds,
      ...value,
    });
    if (
      full.action.amountMl >
      (await resolvePlantProfile(this.db, existing.plant.profileKey)).irrigation.limits
        .maxPerCycleMl
    )
      throw new DomainError(
        'IRRIGATION_LIMIT_EXCEEDED',
        'The rule amount exceeds the plant profile limit.',
        400,
      );
    return this.db.automationRule.update({ where: { id }, data: full });
  }
  async deleteRule(id: string): Promise<void> {
    const rule = await this.db.automationRule.findUnique({
      where: { id },
      include: { plant: true },
    });
    if (!rule || rule.plant.archivedAt)
      throw new DomainError('RULE_NOT_FOUND', 'The automation rule was not found.', 404);
    await this.db.automationRule.delete({ where: { id } });
  }
  async evaluate(nodeId: string, telemetry: Telemetry): Promise<void> {
    if (this.activeNodes.has(nodeId)) return;
    const now = new Date();
    const timestamp = new Date(telemetry.timestamp);
    if (now.getTime() - timestamp.getTime() > this.config.value.sensorFreshnessSeconds * 1000)
      return;
    const soil = telemetry.readings.find((reading) => reading.measurement === 'soil_moisture');
    if (!soil) return;
    this.activeNodes.add(nodeId);
    try {
      const plant = await this.db.plant.findUnique({
        where: { nodeId },
        include: { automationRules: { where: { enabled: true, module: 'irrigation' } } },
      });
      if (!plant) return;
      for (const rule of plant.automationRules) {
        const condition = automationConditionSchema.parse(rule.condition);
        const action = automationActionSchema.parse(rule.action);
        if (
          !automationMatches(
            soil.value,
            condition.threshold,
            now,
            rule.lastTriggeredAt,
            rule.cooldownSeconds,
          )
        )
          continue;
        try {
          await this.irrigation.irrigate(
            plant.id,
            { amountMl: action.amountMl },
            'AUTOMATION',
            rule.id,
          );
          break;
        } catch (error) {
          const code = error instanceof DomainError ? error.code : 'AUTOMATION_FAILED';
          this.logger.event('warn', 'irrigation', 'automation.blocked', {
            nodeId,
            plantId: plant.id,
            ruleId: rule.id,
            code,
          });
          // Throttle blocked audits to one per rule cooldown to avoid telemetry floods.
          const changed = await this.db.automationRule.updateMany({
            where: {
              id: rule.id,
              OR: [
                { lastTriggeredAt: null },
                { lastTriggeredAt: { lte: new Date(now.getTime() - rule.cooldownSeconds * 1000) } },
              ],
            },
            data: { lastTriggeredAt: now },
          });
          if (changed.count)
            await this.db.auditEvent.create({
              data: {
                module: 'irrigation',
                event: 'action.failed',
                plantId: plant.id,
                nodeId,
                ruleId: rule.id,
                details: { code },
              },
            });
        }
      }
    } finally {
      this.activeNodes.delete(nodeId);
    }
  }
}
