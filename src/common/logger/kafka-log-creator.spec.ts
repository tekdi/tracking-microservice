import { logLevel } from 'kafkajs';
import { createKafkaLogCreator } from './kafka-log-creator';

function fakeLogger() {
  const calls: { level: string; message: string; fields: any }[] = [];
  return {
    calls,
    write: (level: string, message: string, fields: any) => {
      calls.push({ level, message, fields });
    },
  };
}

describe('createKafkaLogCreator', () => {
  it('maps kafkajs levels and keeps its details as fields', () => {
    const logger = fakeLogger();
    const log = createKafkaLogCreator(logger as any)(logLevel.INFO);

    log({
      namespace: 'Connection',
      level: logLevel.ERROR,
      label: 'ERROR',
      log: {
        timestamp: '2026-12-04T00:00:00.000Z',
        logger: 'kafkajs',
        message: 'Connection error: getaddrinfo ENOTFOUND broker',
        broker: 'broker:9092',
        clientId: 'tracking-service',
        error: 'getaddrinfo ENOTFOUND broker',
        stack: 'Error: getaddrinfo ENOTFOUND broker\n    at x',
      } as any,
    });
    log({
      namespace: 'Producer',
      level: logLevel.WARN,
      label: 'WARN',
      log: { message: 'partitioner changed' } as any,
    });

    expect(logger.calls[0].level).toBe('error');
    expect(logger.calls[0].message).toBe(
      'Connection error: getaddrinfo ENOTFOUND broker',
    );
    expect(logger.calls[0].fields).toEqual({
      context: 'kafkajs',
      kafkaNamespace: 'Connection',
      broker: 'broker:9092',
      clientId: 'tracking-service',
      error: {
        message: 'getaddrinfo ENOTFOUND broker',
        stack: 'Error: getaddrinfo ENOTFOUND broker\n    at x',
      },
    });
    expect(logger.calls[1].level).toBe('warn');
    expect(logger.calls[1].fields.error).toBeUndefined();
  });
});
