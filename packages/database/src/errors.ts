import type { ErrorCode } from '@learning-labs/contracts';

export class DomainError extends Error {
  constructor(public code: ErrorCode, message: string, public details?: unknown) {
    super(message);
  }
}
