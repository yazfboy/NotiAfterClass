import type { NextFunction, Request, Response } from 'express';

export class HttpError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, message: string, code = 'ERROR', details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isSqliteError(err: unknown): err is Error & { errcode?: number; code?: string } {
  return typeof err === 'object' && err !== null && 'message' in err && typeof (err as { message: unknown }).message === 'string';
}

export function isUniqueConstraintError(err: unknown): boolean {
  if (!isSqliteError(err)) return false;
  return err.message.includes('UNIQUE constraint failed');
}

export function isForeignKeyConstraintError(err: unknown): boolean {
  if (!isSqliteError(err)) return false;
  return err.message.includes('FOREIGN KEY constraint failed');
}

export function createErrorHandler(logger: { error: (msg: string, meta?: Record<string, unknown>) => void }) {
  return (err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    if (err instanceof HttpError) {
      res.status(err.status).json({
        error: err.message,
        code: err.code,
        ...(err.details !== undefined ? { details: err.details } : {}),
      });
      return;
    }

    if (
      typeof err === 'object' &&
      err !== null &&
      ((err as { type?: string }).type === 'entity.too.large' ||
        (err as { status?: number }).status === 413)
    ) {
      res.status(413).json({
        error: 'Dữ liệu gửi lên vượt quá giới hạn dung lượng cho phép.',
        code: 'PAYLOAD_TOO_LARGE',
      });
      return;
    }

    if (
      err instanceof SyntaxError &&
      'status' in err &&
      (err as { status?: number }).status === 400
    ) {
      res.status(400).json({
        error: 'Dữ liệu JSON không hợp lệ.',
        code: 'INVALID_JSON',
      });
      return;
    }

    logger.error('Unhandled request error', {
      name: err instanceof Error ? err.name : 'UnknownError',
      message: err instanceof Error ? err.message : String(err),
    });

    res.status(500).json({
      error: 'Lỗi máy chủ nội bộ.',
      code: 'INTERNAL_ERROR',
    });
  };
}
