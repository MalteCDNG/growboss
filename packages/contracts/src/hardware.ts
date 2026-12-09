import { z } from 'zod';

export const boardSchema = z.enum(['esp32', 'esp32c3', 'esp32s3']);
export type Board = z.infer<typeof boardSchema>;
const gpioSchema = z.number().int().min(0).max(48);
const rawAdcSchema = z.number().int().min(0).max(4095);
export const nodeHardwareSchema = z
  .object({
    soil: z
      .object({ enabled: z.boolean(), pin: gpioSchema, dryRaw: rawAdcSchema, wetRaw: rawAdcSchema })
      .strict(),
    tank: z
      .object({
        enabled: z.boolean(),
        pin: gpioSchema,
        emptyRaw: rawAdcSchema,
        fullRaw: rawAdcSchema,
      })
      .strict(),
    pump: z
      .object({
        enabled: z.boolean(),
        pin: gpioSchema,
        activeHigh: z.boolean(),
        flowMlPerSecond: z.number().finite().positive().max(100),
      })
      .strict(),
    light: z.object({ enabled: z.boolean(), pin: gpioSchema, activeHigh: z.boolean() }).strict(),
  })
  .strict()
  .superRefine((hardware, context) => {
    if (hardware.soil.dryRaw === hardware.soil.wetRaw)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['soil', 'wetRaw'],
        message: 'Dry and wet calibration must differ',
      });
    if (hardware.tank.emptyRaw === hardware.tank.fullRaw)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['tank', 'fullRaw'],
        message: 'Empty and full calibration must differ',
      });
    if (hardware.pump.enabled && !hardware.tank.enabled)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['tank', 'enabled'],
        message: 'An enabled pump requires an enabled tank sensor',
      });
  });
export type NodeHardware = z.infer<typeof nodeHardwareSchema>;
export const boardPinPolicy: Record<
  Board,
  { sensors: readonly number[]; outputs: readonly number[] }
> = {
  esp32: {
    sensors: [32, 33, 34, 35, 36, 39],
    outputs: [4, 13, 14, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33],
  },
  esp32c3: { sensors: [0, 1, 3, 4], outputs: [4, 5, 6, 7, 10] },
  esp32s3: {
    sensors: [1, 2, 4, 5, 6, 7, 8, 9, 10],
    outputs: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21, 38, 39, 40, 41, 42],
  },
};
const defaultPins = {
  esp32: { soil: 34, tank: 35, pump: 26, light: 27 },
  esp32c3: { soil: 0, tank: 1, pump: 6, light: 7 },
  esp32s3: { soil: 1, tank: 2, pump: 16, light: 17 },
};

export function defaultNodeHardware(board: Board, enabled = false): NodeHardware {
  const pins = defaultPins[board];
  return {
    soil: { enabled, pin: pins.soil, dryRaw: 3000, wetRaw: 1000 },
    tank: { enabled, pin: pins.tank, emptyRaw: 1000, fullRaw: 3000 },
    pump: { enabled, pin: pins.pump, activeHigh: true, flowMlPerSecond: 10 },
    light: { enabled, pin: pins.light, activeHigh: true },
  };
}
