import {
  logLevel as KafkaLogLevel,
  logCreator as KafkaLogCreator,
} from 'kafkajs';
import { LoggerService } from './logger.service';

const LEVELS: Record<number, 'error' | 'warn' | 'info' | 'debug'> = {
  [KafkaLogLevel.NOTHING]: 'error',
  [KafkaLogLevel.ERROR]: 'error',
  [KafkaLogLevel.WARN]: 'warn',
  [KafkaLogLevel.INFO]: 'info',
  [KafkaLogLevel.DEBUG]: 'debug',
};

/**
 * Sends the kafkajs client's own log lines (connection errors, retries, warnings)
 * through LoggerService, so they have the same JSON format as every other line
 * instead of kafkajs' default console format.
 */
export function createKafkaLogCreator(logger: LoggerService): KafkaLogCreator {
  return () =>
    ({ namespace, level, log }) => {
      const { message, error, stack, ...extra } = log || ({} as any);
      // kafkajs adds its own timestamp and logger name; the logger adds ours.
      delete extra.timestamp;
      delete extra.logger;
      const fields: Record<string, unknown> = {
        context: 'kafkajs',
        kafkaNamespace: namespace,
        ...extra,
      };
      if (error !== undefined) {
        fields.error = stack ? { message: String(error), stack } : error;
      }
      logger.write(LEVELS[level] ?? 'info', String(message ?? ''), fields);
    };
}
