import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { LoggerService, LogLevel } from '../logger/logger.service';
import { requestContext, RequestContextStore } from '../logger/request-context';
import { stripQuery } from '../logger/log-utils';

const REQUEST_ID_HEADER = 'x-request-id';
const VALID_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** Paths that are logged at debug level when they succeed (health checks, retired telemetry). */
const QUIET_PATHS = [/^\/v1\/tracking\/?$/, /^\/v1\/tracking\/telemetry\/?$/];

function headerValue(value: string | string[] | undefined): string | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  return typeof single === 'string' && single.trim() !== ''
    ? single.trim()
    : undefined;
}

/**
 * For every HTTP request:
 *  1. takes the caller's X-Request-Id (or generates one) and returns it in the response;
 *  2. keeps requestId and tenantId in AsyncLocalStorage, so every log line written
 *     while handling the request carries them;
 *  3. writes one access-log line when the response finishes (or the client disconnects):
 *     method, route, status, duration. Bodies, query strings and headers are not logged.
 *
 * Works with the @Res() style the controllers use, because it listens to the
 * response's 'finish' event instead of the handler's return value.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  constructor(private readonly logger: LoggerService) {}

  use(req: Request, res: Response, next: NextFunction) {
    const incomingId = headerValue(req.headers[REQUEST_ID_HEADER]);
    const requestId =
      incomingId && VALID_REQUEST_ID.test(incomingId)
        ? incomingId
        : randomUUID();

    const tenantId =
      headerValue(req.headers['tenantid']) ??
      headerValue(req.headers['x-tenant-id']);

    const path = stripQuery(req.originalUrl || req.url) || '';
    const store: RequestContextStore = {
      requestId,
      tenantId,
      method: req.method,
      path,
    };

    res.setHeader('X-Request-Id', requestId);

    const startedAt = process.hrtime.bigint();
    let logged = false;

    const writeAccessLog = (aborted: boolean) => {
      if (logged) {
        return;
      }
      logged = true;
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      const statusCode = res.statusCode;
      const route = req.route?.path
        ? `${req.baseUrl || ''}${req.route.path}`
        : undefined;

      let level: LogLevel = 'info';
      if (aborted) {
        level = 'warn';
      } else if (statusCode >= 500) {
        level = 'error';
      } else if (statusCode >= 400) {
        level = 'warn';
      } else if (QUIET_PATHS.some((pattern) => pattern.test(path))) {
        level = 'debug';
      }

      requestContext.run(store, () => {
        this.logger.write(
          level,
          aborted
            ? `${req.method} ${path} aborted by client`
            : `${req.method} ${path} ${statusCode}`,
          {
            context: 'http',
            type: 'access',
            method: req.method,
            path,
            route,
            statusCode,
            durationMs: Math.round(durationMs * 10) / 10,
            responseBytes: Number(res.getHeader('content-length')) || undefined,
            userAgent: headerValue(req.headers['user-agent']),
            aborted: aborted || undefined,
          },
        );
      });
    };

    res.on('finish', () => writeAccessLog(false));
    res.on('close', () => {
      if (!res.writableFinished) {
        writeAccessLog(true);
      }
    });

    requestContext.run(store, () => next());
  }
}
