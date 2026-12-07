import { LoggerService as NestLoggerService } from '@nestjs/common';
import { LoggerService } from './logger.service';

/**
 * Routes NestJS's own logs (start-up, route mapping, TypeORM, KafkaService's
 * `new Logger(...)`, uncaught exceptions) through LoggerService, so the whole
 * process writes one JSON format. Passed to NestFactory.create() in main.ts.
 *
 * Nest calls: log(message, context), error(message, stack?, context?).
 */
export class NestLoggerAdapter implements NestLoggerService {
  constructor(private readonly logger: LoggerService = new LoggerService()) {}

  log(message: any, ...params: any[]) {
    this.logger.write('info', this.text(message), {
      context: this.context(params),
    });
  }

  error(message: any, ...params: any[]) {
    const context = this.context(params);
    // AllExceptionsFilter has already logged this exception with request details.
    if (context === 'ExceptionsHandler') {
      return;
    }
    const stack =
      params.length > 1 && typeof params[0] === 'string'
        ? params[0]
        : undefined;
    const error =
      message instanceof Error
        ? message
        : stack
          ? { name: 'Error', message: this.text(message), stack }
          : params.find((p) => p instanceof Error);
    this.logger.write('error', this.text(message), { context, error });
  }

  warn(message: any, ...params: any[]) {
    this.logger.write('warn', this.text(message), {
      context: this.context(params),
    });
  }

  debug(message: any, ...params: any[]) {
    this.logger.write('debug', this.text(message), {
      context: this.context(params),
    });
  }

  verbose(message: any, ...params: any[]) {
    this.logger.write('debug', this.text(message), {
      context: this.context(params),
    });
  }

  fatal(message: any, ...params: any[]) {
    this.logger.write('error', this.text(message), {
      context: this.context(params),
      fatal: true,
    });
  }

  /** Nest passes the context as the last string argument. */
  private context(params: any[]): string | undefined {
    const last = params[params.length - 1];
    return typeof last === 'string' ? last : undefined;
  }

  private text(message: any): string {
    if (typeof message === 'string') {
      return message;
    }
    if (message instanceof Error) {
      return message.message;
    }
    try {
      return JSON.stringify(message);
    } catch {
      return String(message);
    }
  }
}
