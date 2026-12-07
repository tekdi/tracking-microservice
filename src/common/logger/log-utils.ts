/**
 * Helpers that turn arbitrary values into safe, serialisable log fields.
 *
 * - normaliseError: Error / AxiosError / TypeORM errors lose everything under
 *   JSON.stringify ("{}"); this keeps name, message, code, stack and, for HTTP
 *   calls, the upstream status and URL (never headers or bodies).
 * - redact: masks secrets by key name, truncates long strings, bounds depth.
 */

const MAX_STRING_LENGTH = 2000;
const MAX_STACK_LINES = 15;
const MAX_DEPTH = 5;
const MAX_ARRAY_ITEMS = 50;
const REDACTED = '[REDACTED]';

const SENSITIVE_KEY =
  /^(authorization|proxy-authorization|cookie|set-cookie|password|passwd|secret|token|access[-_]?token|refresh[-_]?token|id[-_]?token|api[-_]?key|x-api-key|client[-_]?secret|private[-_]?key)$/i;

export function truncate(value: string, max = MAX_STRING_LENGTH): string {
  if (typeof value !== 'string' || value.length <= max) {
    return value;
  }
  return `${value.slice(0, max)}...[truncated ${value.length - max} chars]`;
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

/** Removes the query string, which may carry tokens or personal data. */
export function stripQuery(url?: string): string | undefined {
  if (typeof url !== 'string') {
    return url;
  }
  const index = url.indexOf('?');
  return index === -1 ? url : url.slice(0, index);
}

export function redact(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return truncate(value);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value !== 'object') {
    return typeof value === 'function' ? undefined : value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Error) {
    return normaliseError(value);
  }
  if (Buffer.isBuffer(value)) {
    return `[Buffer ${value.length} bytes]`;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  if (depth >= MAX_DEPTH) {
    return Array.isArray(value) ? '[Array]' : '[Object]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => redact(item, depth + 1, seen));
    if (value.length > MAX_ARRAY_ITEMS) {
      items.push(`...[${value.length - MAX_ARRAY_ITEMS} more items]`);
    }
    return items;
  }

  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    output[key] = isSensitiveKey(key)
      ? REDACTED
      : redact(item, depth + 1, seen);
  }
  return output;
}

function trimStack(stack?: string): string | undefined {
  if (typeof stack !== 'string') {
    return undefined;
  }
  return stack.split('\n').slice(0, MAX_STACK_LINES).join('\n');
}

/**
 * Converts whatever was passed as "error" into a loggable value.
 * Strings are kept as they are: existing calls pass short codes such as
 * 'BAD_REQUEST' or 'NOT_FOUND' in this position.
 */
export function normaliseError(error: unknown): unknown {
  if (error === null || error === undefined) {
    return undefined;
  }
  if (typeof error === 'string') {
    return truncate(error);
  }
  if (typeof error !== 'object') {
    return String(error);
  }

  const err = error as Record<string, any>;
  const looksLikeError =
    error instanceof Error ||
    (typeof err.message === 'string' && typeof err.stack === 'string');

  if (!looksLikeError) {
    return redact(error);
  }

  const result: Record<string, unknown> = {
    name: err.name,
    message: truncate(String(err.message ?? '')),
  };
  if (err.code !== undefined) {
    result.code = err.code;
  }

  // AxiosError: record where the call went and what came back, never headers or bodies.
  if (err.isAxiosError) {
    result.httpMethod = err.config?.method?.toUpperCase();
    result.url = stripQuery(err.config?.url);
    if (err.response) {
      result.httpStatus = err.response.status;
      const upstreamMessage =
        err.response.data?.message ?? err.response.data?.error;
      if (typeof upstreamMessage === 'string') {
        result.upstreamMessage = truncate(upstreamMessage, 500);
      }
    }
  }

  // TypeORM QueryFailedError: keep the Postgres error code, not the query or its parameters.
  if (err.driverError && typeof err.driverError === 'object') {
    result.dbCode = err.driverError.code;
    if (err.driverError.detail) {
      result.dbDetail = truncate(String(err.driverError.detail), 500);
    }
  }

  // HttpException: keep the status Nest will answer with.
  if (typeof err.getStatus === 'function') {
    try {
      result.httpStatus = err.getStatus();
    } catch {
      // ignore
    }
  }

  result.stack = trimStack(err.stack);
  return result;
}

/**
 * The "user" argument has been used for user ids, tracking ids and, in a few
 * places, whole records. Only a single identifier is ever written.
 */
export function toUserField(user: unknown): string | undefined {
  if (user === null || user === undefined || user === '') {
    return undefined;
  }
  if (typeof user === 'string') {
    return truncate(user, 200);
  }
  if (typeof user === 'number') {
    return String(user);
  }
  if (typeof user === 'object') {
    const candidate =
      (user as Record<string, unknown>).userId ??
      (user as Record<string, unknown>).id;
    return typeof candidate === 'string' || typeof candidate === 'number'
      ? String(candidate)
      : undefined;
  }
  return undefined;
}

/** JSON.stringify that never throws (circular references, BigInt). */
export function safeStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(value, (_key, item) => {
      if (typeof item === 'bigint') {
        return item.toString();
      }
      if (item && typeof item === 'object') {
        if (seen.has(item)) {
          return '[Circular]';
        }
        seen.add(item);
      }
      return item;
    });
  } catch (e) {
    return JSON.stringify({
      message: 'Unserialisable log record',
      error: String(e),
    });
  }
}
