export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly isOperational: boolean;

  constructor(message: string, statusCode: number = 500, code: string = 'INTERNAL_ERROR', isOperational: boolean = true) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = isOperational;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message: string = 'Authentication required to access this resource') {
    super(message, 401, 'UNAUTHORIZED');
  }
}

export class ForbiddenError extends AppError {
  constructor(message: string = 'You do not have permission to perform this action in this organization') {
    super(message, 403, 'FORBIDDEN');
  }
}

export class ValidationError extends AppError {
  public readonly errors?: Record<string, string[]>;

  constructor(message: string = 'Validation failed', errors?: Record<string, string[]>) {
    super(message, 400, 'VALIDATION_ERROR');
    this.errors = errors;
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string = 'Resource') {
    super(`${resource} not found`, 404, 'NOT_FOUND');
  }
}

export class ConflictError extends AppError {
  constructor(message: string = 'Resource already exists or conflicts with current state') {
    super(message, 409, 'CONFLICT');
  }
}

export class DatabaseError extends AppError {
  constructor(_message: string = 'A database error occurred') {
    // Sanitize database message to prevent leaking internal PostgreSQL details
    super('An internal database error occurred. Please contact support.', 500, 'DATABASE_ERROR');
  }
}

export function sanitizeError(error: unknown): { message: string; code: string; statusCode: number } {
  if (error instanceof AppError) {
    return {
      message: error.message,
      code: error.code,
      statusCode: error.statusCode,
    };
  }

  // Handle Zod validation errors
  if (error && typeof error === 'object' && ('issues' in error || (error as any).name === 'ZodError')) {
    const issues = (error as any).issues;
    const msg = Array.isArray(issues) && issues.length > 0
      ? issues.map((i: any) => `${i.path?.join('.') ? `${i.path.join('.')}: ` : ''}${i.message}`).join(', ')
      : 'Validation failed';
    return {
      message: msg,
      code: 'VALIDATION_ERROR',
      statusCode: 400,
    };
  }

  // Handle Supabase/Postgrest errors or Error instances
  const rawMsg =
    error instanceof Error
      ? error.message
      : typeof error === 'object' && error !== null && 'message' in error
      ? String((error as any).message)
      : '';

  if (rawMsg) {
    const lower = rawMsg.toLowerCase();
    if (
      lower.includes('live call') ||
      lower.includes('cannot delete') ||
      lower.includes('not allowed') ||
      lower.includes('permission') ||
      lower.includes('forbidden') ||
      lower.includes('unauthorized') ||
      lower.includes('insufficient') ||
      lower.includes('not found') ||
      lower.includes('already exists') ||
      lower.includes('already has an active call') ||
      lower.includes('duplicate') ||
      lower.includes('violates foreign key') ||
      lower.includes('violates row-level security') ||
      lower.includes('row-level security')
    ) {
      // Clean up PostgreSQL constraint error wrappers if needed
      let cleanMsg = rawMsg;
      if (lower.includes('cannot delete lead while a live call is in progress')) {
        cleanMsg = rawMsg;
      } else if (lower.includes('row-level security')) {
        cleanMsg = 'Operation rejected: You do not have permission to modify these records.';
      }

      return {
        message: cleanMsg,
        code: 'ACTION_FAILED',
        statusCode: 400,
      };
    }
  }

  console.error('[sanitizeError] Unhandled server error:', error);

  return {
    message: 'An unexpected system error occurred.',
    code: 'INTERNAL_SERVER_ERROR',
    statusCode: 500,
  };
}
