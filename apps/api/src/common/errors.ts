import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { ZodError, ZodType } from 'zod';
import { DomainError } from '../modules/irrigation/domain/safety';
import { StructuredLogger } from './logging';

export function parseInput<T>(schema: ZodType<T>, value: unknown): T {
  return schema.parse(value);
}

// Shared packages may load Zod's CJS entry while an ESM test/app uses its ESM
// entry. Validate the public error shape instead of relying only on identity.
function isZodError(error: unknown): error is ZodError {
  return (
    error instanceof ZodError ||
    (error instanceof Error &&
      error.name === 'ZodError' &&
      'issues' in error &&
      Array.isArray(error.issues) &&
      'flatten' in error &&
      typeof error.flatten === 'function')
  );
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  constructor(private readonly logger: StructuredLogger) {}
  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (error instanceof Error && 'type' in error) {
      if (error.type === 'entity.parse.failed') {
        response.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: 'The request contains malformed JSON.' },
        });
        return;
      }
      if (error.type === 'entity.too.large') {
        response.status(413).json({
          error: {
            code: 'PAYLOAD_TOO_LARGE',
            message: 'The request body exceeds the size limit.',
          },
        });
        return;
      }
    }
    if (isZodError(error)) {
      response.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'The request is invalid.',
          details: error.flatten(),
        },
      });
      return;
    }
    if (error instanceof DomainError) {
      response.status(error.status).json({ error: { code: error.code, message: error.message } });
      return;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        response.status(409).json({
          error: {
            code: 'CONFLICT',
            message: 'The resource already exists or the node is assigned to another plant.',
          },
        });
        return;
      }
      if (error.code === 'P2003') {
        response.status(409).json({
          error: {
            code: 'RESOURCE_IN_USE',
            message: 'The resource has dependencies and cannot be removed.',
          },
        });
        return;
      }
      if (error.code === 'P2025') {
        response
          .status(404)
          .json({ error: { code: 'NOT_FOUND', message: 'The resource was not found.' } });
        return;
      }
    }
    if (error instanceof HttpException) {
      const status = error.getStatus();
      const code =
        status === 400
          ? 'VALIDATION_ERROR'
          : status === 413
            ? 'PAYLOAD_TOO_LARGE'
            : `HTTP_${status}`;
      response.status(status).json({
        error: {
          code,
          message: status === 413 ? 'The request body exceeds the size limit.' : error.message,
        },
      });
      return;
    }
    this.logger.event('error', 'api', 'request.failed', {
      error: error instanceof Error ? error.name : 'UnknownError',
    });
    response
      .status(500)
      .json({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected server error occurred.' } });
  }
}
