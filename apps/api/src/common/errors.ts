import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { ApiErrorCode } from '@pinrag/shared';
import { redactText } from './crypto.js';

export class AppError extends HttpException {
  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    status: HttpStatus,
    public readonly retryable = false,
    public readonly details?: Record<string, unknown>,
  ) {
    super({ code, message, retryable, details }, status);
  }
}

function statusToCode(status: number): ApiErrorCode {
  if (status === 400 || status === 422) return 'VALIDATION_ERROR';
  if (status === 401) return 'UNAUTHENTICATED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'REVISION_CONFLICT';
  if (status === 410) return 'SOURCE_SUPERSEDED';
  if (status === 413 || status === 429) return 'LIMIT_EXCEEDED';
  if (status === 503) return 'PROVIDER_ERROR';
  return 'INTERNAL_ERROR';
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<{ headers?: Record<string, string | undefined>; requestId?: string; path?: string }>();
    const res = ctx.getResponse<{ status: (code: number) => { json: (body: unknown) => void } }>();
    const requestId = req.requestId ?? req.headers?.['x-request-id'] ?? randomUUID();

    if (exception instanceof AppError) {
      res.status(exception.getStatus()).json({
        requestId,
        code: exception.code,
        message: redactText(exception.message),
        retryable: exception.retryable,
        ...(exception.details ? { details: exception.details } : {}),
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const rawMsg =
        typeof body === 'string'
          ? body
          : typeof (body as { message?: unknown }).message === 'string'
            ? (body as { message: string }).message
            : Array.isArray((body as { message?: unknown }).message)
              ? (body as { message: string[] }).message.join('; ')
              : exception.message;
      // Preserve legacy v1 responses compatibility while ensuring consistent shape
      res.status(status).json({
        requestId,
        code: statusToCode(status),
        message: redactText(rawMsg),
        retryable: status === 429 || status >= 500,
      });
      return;
    }

    const msg = exception instanceof Error ? exception.message : 'Internal server error';
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      requestId,
      code: 'INTERNAL_ERROR',
      message: redactText(msg),
      retryable: false,
    });
  }
}
