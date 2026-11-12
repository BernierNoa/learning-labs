import type { ErrorCode } from '@learning-labs/contracts';

export class ApiError extends Error {
  constructor(public status: number, public code: ErrorCode, message: string, public details?: unknown) {
    super(message);
  }
}

export const STATUS_FOR_CODE: Partial<Record<ErrorCode, number>> = {
  VALIDATION_ERROR: 400, UNAUTHENTICATED: 401, FORBIDDEN_ORIGIN: 403, NOT_FOUND: 404, CONFLICT: 409,
  INVALID_STATE: 409, RUN_ALREADY_ACTIVE: 409, CONNECTOR_NOT_CONFIGURED: 409, STEP_NOT_SUPPORTED: 409, UNSUPPORTED_FILE_TYPE: 415,
  FILE_TOO_LARGE: 413, TOO_MANY_DOCUMENTS: 409, DUPLICATE_DOCUMENT: 409,
};
