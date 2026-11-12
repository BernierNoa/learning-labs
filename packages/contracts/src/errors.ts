export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'FORBIDDEN_ORIGIN',
  'NOT_FOUND',
  'CONFLICT',
  'INVALID_STATE',
  'RUN_ALREADY_ACTIVE',
  'CONNECTOR_NOT_CONFIGURED',
  'STEP_NOT_SUPPORTED',
  'UNSUPPORTED_FILE_TYPE',
  'FILE_TOO_LARGE',
  'TOO_MANY_DOCUMENTS',
  'DUPLICATE_DOCUMENT',
  'INTERNAL_ERROR',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export type ApiErrorBody = {
  error: { code: ErrorCode; message: string; details?: unknown };
};

export const CONNECTOR_NOT_CONFIGURED_MESSAGE = 'Connecteur non configuré';
