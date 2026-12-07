import {
  BadRequestException,
  Controller,
  Get,
  INestApplication,
  NotFoundException,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AllExceptionsFilter } from './all-exceptions.filter';
import {
  getWinstonLogger,
  resetWinstonLoggerForTests,
} from '../logger/logger.service';

@Controller('t')
class ThrowingController {
  @Get('bad')
  bad() {
    throw new BadRequestException(['userId - must be a UUID']);
  }

  @Get('missing')
  missing() {
    throw new NotFoundException('nothing here');
  }

  @Get('boom')
  boom() {
    throw new Error('database down');
  }
}

async function createApp(withFilter: boolean): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    controllers: [ThrowingController],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  if (withFilter) {
    app.useGlobalFilters(
      new AllExceptionsFilter(app.get(HttpAdapterHost).httpAdapter),
    );
  }
  await app.init();
  return app;
}

describe('AllExceptionsFilter', () => {
  let plain: INestApplication;
  let filtered: INestApplication;
  let records: any[];

  beforeAll(async () => {
    plain = await createApp(false);
    filtered = await createApp(true);
  });

  afterAll(async () => {
    await plain.close();
    await filtered.close();
  });

  beforeEach(() => {
    resetWinstonLoggerForTests();
    records = [];
    const winstonLogger = getWinstonLogger();
    jest.spyOn(winstonLogger, 'log').mockImplementation((entry: any) => {
      records.push(entry.record);
      return winstonLogger;
    });
  });

  afterEach(() => jest.restoreAllMocks());

  it.each(['/t/bad', '/t/missing', '/t/boom'])(
    'answers %s exactly as Nest does without the filter',
    async (path) => {
      const before = await request(plain.getHttpServer()).get(path);
      const after = await request(filtered.getHttpServer()).get(path);
      expect(after.status).toBe(before.status);
      expect(after.body).toEqual(before.body);
    },
  );

  it('logs a 4xx as warn with the response message', async () => {
    await request(filtered.getHttpServer()).get('/t/bad?userId=x');
    const record = records.find((r) => r.context === 'exception-filter');
    expect(record).toMatchObject({
      level: 'warn',
      statusCode: 400,
      responseMessage: ['userId - must be a UUID'],
      message: 'Request failed: GET /t/bad 400',
    });
  });

  it('logs an unknown error as error with its stack', async () => {
    await request(filtered.getHttpServer()).get('/t/boom');
    const record = records.find((r) => r.context === 'exception-filter');
    expect(record.level).toBe('error');
    expect(record.statusCode).toBe(500);
    expect(record.error.message).toBe('database down');
    expect(record.error.stack).toContain('database down');
  });
});
