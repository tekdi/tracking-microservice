import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { LoggerService } from '../logger/logger.service';

/**
 * Global filter that only adds logging: it records every exception that reaches
 * Nest (validation errors, errors thrown out of services) and then hands over to
 * Nest's BaseExceptionFilter, so the HTTP response is exactly what it was before.
 *
 * - HttpException 4xx: warn, with Nest's response message (e.g. validation messages)
 * - HttpException 5xx: error, with stack
 * - Anything else: error, with stack and, for HTTP calls, upstream status/URL.
 *   BaseExceptionFilter also logs these under the 'ExceptionsHandler' context;
 *   NestLoggerAdapter drops that duplicate.
 */
@Catch()
export class AllExceptionsFilter extends BaseExceptionFilter {
  private readonly logger = new LoggerService();

  catch(exception: unknown, host: ArgumentsHost) {
    if (host.getType() === 'http') {
      try {
        const request = host.switchToHttp().getRequest();
        const method = request?.method;
        const path = (request?.originalUrl || request?.url || '').split('?')[0];

        if (exception instanceof HttpException) {
          const status = exception.getStatus();
          const body = exception.getResponse();
          const responseMessage =
            typeof body === 'object' && body !== null
              ? (body as any).message
              : body;
          this.logger.write(
            status >= 500 ? 'error' : 'warn',
            `Request failed: ${method} ${path} ${status}`,
            {
              context: 'exception-filter',
              statusCode: status,
              responseMessage,
              error: status >= 500 ? exception : undefined,
            },
          );
        } else {
          this.logger.write('error', `Unhandled exception: ${method} ${path}`, {
            context: 'exception-filter',
            statusCode: 500,
            error: exception,
          });
        }
      } catch {
        // Logging must never change how the error is answered.
      }
    }

    super.catch(exception, host);
  }
}
