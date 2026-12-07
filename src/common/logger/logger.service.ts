import { Injectable } from '@nestjs/common';
import * as winston from 'winston';
import { getRequestContext } from './request-context';
import {
  normaliseError,
  redact,
  safeStringify,
  toUserField,
  truncate,
} from './log-utils';

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

/** Extra structured fields for a log line (durations, counts, ids, ...). */
export interface LogFields {
  context?: string;
  user?: unknown;
  error?: unknown;
  [key: string]: unknown;
}

const VALID_LEVELS = [
  'error',
  'warn',
  'info',
  'http',
  'verbose',
  'debug',
  'silly',
];
const RESERVED_FIELDS = new Set([
  'timestamp',
  'level',
  'service',
  'env',
  'requestId',
  'tenantId',
  'context',
  'user',
  'message',
  'error',
]);

/**
 * One winston logger for the whole process (previously every module created its
 * own instance, each opening the same log files). Created on first use so that
 * ConfigModule has already loaded .env into process.env.
 *
 * Configuration (environment variables):
 *   LOG_LEVEL    error | warn | info | debug   (default: info)
 *   LOG_TO_FILE  'true' to also write error.log and combined.log (default: off;
 *                in containers stdout is what gets collected)
 *   LOG_DIR      folder for the log files      (default: current folder)
 *   SERVICE_NAME value of the "service" field  (default: tracking-service)
 */
let sharedLogger: winston.Logger | undefined;

function createWinstonLogger(): winston.Logger {
  const configuredLevel = (process.env.LOG_LEVEL || 'info').toLowerCase();
  const level = VALID_LEVELS.includes(configuredLevel)
    ? configuredLevel
    : 'info';

  const format = winston.format.printf((info) => safeStringify(info.record));

  const transports: winston.transport[] = [new winston.transports.Console()];
  if ((process.env.LOG_TO_FILE || '').toLowerCase() === 'true') {
    const dir = process.env.LOG_DIR
      ? process.env.LOG_DIR.replace(/\/+$/, '') + '/'
      : '';
    transports.push(
      new winston.transports.File({
        filename: `${dir}error.log`,
        level: 'error',
      }),
      new winston.transports.File({ filename: `${dir}combined.log` }),
    );
  }

  return winston.createLogger({ level, format, transports });
}

export function getWinstonLogger(): winston.Logger {
  if (!sharedLogger) {
    sharedLogger = createWinstonLogger();
  }
  return sharedLogger;
}

/** For tests only: forget the shared logger so the next call re-reads the environment. */
export function resetWinstonLoggerForTests(): void {
  sharedLogger = undefined;
}

/**
 * Structured JSON logger. Every line has the same shape:
 *
 *   { timestamp, level, service, env, requestId, tenantId, context, user,
 *     message, error, ...extra fields }
 *
 * requestId and tenantId come from the current request (RequestContextMiddleware).
 * The public methods keep the signatures the services already use.
 */
@Injectable()
export class LoggerService {
  /** Informational message. `user` is the id the line relates to. */
  log(
    message: string,
    context?: string,
    user?: unknown,
    level: LogLevel = 'info',
  ) {
    this.write(level, message, { context, user });
  }

  /**
   * Error message. `error` may be a short code ('NOT_FOUND'), an Error, an
   * AxiosError or a TypeORM error: message, code, stack and upstream status are kept.
   */
  error(message: string, error?: unknown, context?: string, user?: unknown) {
    this.write('error', message, { context, user, error });
  }

  warn(message: string, context?: string, user?: unknown) {
    this.write('warn', message, { context, user });
  }

  debug(message: string, context?: string, user?: unknown) {
    this.write('debug', message, { context, user });
  }

  /** Writes a line with extra structured fields (durations, counts, ids). */
  write(level: LogLevel, message: string, fields: LogFields = {}) {
    const logger = getWinstonLogger();
    if (!logger.isLevelEnabled(level)) {
      return;
    }

    const { context, user, error, ...extra } = fields;
    const store = getRequestContext();

    const record: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level,
      service: process.env.SERVICE_NAME || 'tracking-service',
      env: process.env.NODE_ENV || undefined,
      requestId: store?.requestId,
      tenantId: store?.tenantId,
      context: typeof context === 'string' ? context : undefined,
      user: toUserField(user),
      message: truncate(
        typeof message === 'string' ? message : safeStringify(message),
      ),
      error: normaliseError(error),
    };

    for (const [key, value] of Object.entries(extra)) {
      if (value !== undefined) {
        record[RESERVED_FIELDS.has(key) ? `field_${key}` : key] = redact(value);
      }
    }

    for (const key of Object.keys(record)) {
      if (record[key] === undefined) {
        delete record[key];
      }
    }

    try {
      logger.log({ level, message: record.message as string, record });
    } catch {
      // Logging must never break a request.
    }
  }
}
