import type { z } from 'zod';
import type { nodeStatusSchema } from '@growboss/contracts';

export type {
  Plant,
  Node,
  Device,
  LightSchedule,
  Health,
  Settings,
  Profile,
  ContainerMonitor,
  ContainerStatus,
} from '@growboss/contracts';
export type {
  SensorReading as Reading,
  IrrigationEvent as Irrigation,
  AutomationRule as Automation,
} from '@growboss/contracts';
export type NodeStatus = z.infer<typeof nodeStatusSchema>;
