import { z } from 'zod';

export const nodeKeySchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const isoDate = z.string().datetime({ offset: true });
