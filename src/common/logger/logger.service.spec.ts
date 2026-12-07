import { Test, TestingModule } from '@nestjs/testing';
import {
  getWinstonLogger,
  LoggerService,
  resetWinstonLoggerForTests,
} from './logger.service';
import { requestContext } from './request-context';

/** Captures the JSON records the logger would print. */
function captureRecords() {
  const records: any[] = [];
  const winstonLogger = getWinstonLogger();
  jest.spyOn(winstonLogger, 'log').mockImplementation((entry: any) => {
    records.push(entry.record);
    return winstonLogger;
  });
  return records;
}

describe('LoggerService', () => {
  let service: LoggerService;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    process.env = { ...originalEnv, LOG_LEVEL: 'info' };
    delete process.env.LOG_TO_FILE;
    resetWinstonLoggerForTests();
    const module: TestingModule = await Test.createTestingModule({
      providers: [LoggerService],
    }).compile();
    service = module.get<LoggerService>(LoggerService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = originalEnv;
    resetWinstonLoggerForTests();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('writes the standard fields', () => {
    const records = captureRecords();
    service.log('Content submitted successfully.', 'api.create.content', 'u-1');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      level: 'info',
      service: 'tracking-service',
      context: 'api.create.content',
      user: 'u-1',
      message: 'Content submitted successfully.',
    });
    expect(typeof records[0].timestamp).toBe('string');
  });

  it('adds requestId and tenantId of the current request', () => {
    const records = captureRecords();
    requestContext.run({ requestId: 'req-1', tenantId: 't-1' }, () => {
      service.log('inside request', 'ctx');
    });
    service.log('outside request', 'ctx');
    expect(records[0]).toMatchObject({ requestId: 'req-1', tenantId: 't-1' });
    expect(records[1].requestId).toBeUndefined();
  });

  it('keeps the message and stack of an Error passed to error()', () => {
    const records = captureRecords();
    service.error(
      'Error generating DID:',
      new Error('boom'),
      'api.issue',
      'u-1',
    );
    expect(records[0].level).toBe('error');
    expect(records[0].error.message).toBe('boom');
    expect(records[0].error.stack).toContain('boom');
  });

  it('keeps string error codes as they are', () => {
    const records = captureRecords();
    service.error('No data found.', 'NOT_FOUND', 'api.get', 'id-1');
    expect(records[0].error).toBe('NOT_FOUND');
  });

  it('writes only an id when a whole record is passed as user', () => {
    const records = captureRecords();
    service.log('Updating', 'ctx', {
      userId: 'u-9',
      assessmentSummary: [{ secret: 'answers' }],
    });
    expect(records[0].user).toBe('u-9');
    expect(JSON.stringify(records[0])).not.toContain('answers');
  });

  it('write() adds extra fields and redacts secrets in them', () => {
    const records = captureRecords();
    service.write('info', 'Outbound call', {
      context: 'http-client',
      durationMs: 12,
      headers: { authorization: 'Bearer x' },
      level: 'should-not-override',
    });
    expect(records[0]).toMatchObject({
      level: 'info',
      durationMs: 12,
      headers: { authorization: '[REDACTED]' },
      field_level: 'should-not-override',
    });
  });

  it('honours LOG_LEVEL', () => {
    const records = captureRecords();
    service.debug('hidden at info level', 'ctx');
    expect(records).toHaveLength(0);

    process.env.LOG_LEVEL = 'debug';
    resetWinstonLoggerForTests();
    const debugRecords = captureRecords();
    service.debug('visible at debug level', 'ctx');
    expect(debugRecords).toHaveLength(1);
  });

  it('never throws, even if the transport fails', () => {
    jest.spyOn(getWinstonLogger(), 'log').mockImplementation(() => {
      throw new Error('disk full');
    });
    expect(() => service.log('x')).not.toThrow();
  });
});
