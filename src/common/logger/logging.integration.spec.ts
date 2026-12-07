import {
  Body,
  Controller,
  INestApplication,
  MiddlewareConsumer,
  Module,
  NestModule,
  Post,
  Res,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import axios from 'axios';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import * as request from 'supertest';
import { Response } from 'express';
import { LoggerModule } from './logger.module';
import {
  getWinstonLogger,
  LoggerService,
  resetWinstonLoggerForTests,
} from './logger.service';
import { RequestContextMiddleware } from '../middleware/request-context.middleware';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';

let upstreamUrl = '';

/** Mimics the services: @Res() handler, awaits I/O, logs, calls another service. */
@Controller('items')
class ItemsController {
  constructor(private readonly loggerService: LoggerService) {}

  @Post('create')
  async create(@Body() body: any, @Res() res: Response) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    this.loggerService.log('Item created.', 'api.create.item', body.userId);
    await axios.get(`${upstreamUrl}/upstream?secret=1`);
    return res.status(201).json({ ok: true });
  }
}

@Module({ imports: [LoggerModule], controllers: [ItemsController] })
class TestAppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}

describe('Logging (integration)', () => {
  let app: INestApplication;
  let upstream: Server;
  let records: any[];

  beforeAll(async () => {
    upstream = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    await new Promise<void>((resolve) => upstream.listen(0, resolve));
    upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

    const moduleRef = await Test.createTestingModule({
      imports: [TestAppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(
      new AllExceptionsFilter(app.get(HttpAdapterHost).httpAdapter),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await new Promise((resolve) => upstream.close(resolve));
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

  it('carries requestId and tenantId from the request into service, outbound and access logs', async () => {
    const response = await request(app.getHttpServer())
      .post('/items/create')
      .set('tenantid', 'tenant-7')
      .set('x-request-id', 'req-abc')
      .send({ userId: 'user-1', answers: 'not logged' });

    expect(response.status).toBe(201);
    expect(response.headers['x-request-id']).toBe('req-abc');

    const serviceLine = records.find((r) => r.context === 'api.create.item');
    const outboundLine = records.find((r) => r.context === 'http-client');
    const accessLine = records.find((r) => r.type === 'access');

    for (const line of [serviceLine, outboundLine, accessLine]) {
      expect(line).toMatchObject({
        requestId: 'req-abc',
        tenantId: 'tenant-7',
      });
    }
    expect(serviceLine.user).toBe('user-1');
    expect(outboundLine.url).toBe(`${upstreamUrl}/upstream`);
    expect(accessLine).toMatchObject({
      statusCode: 201,
      route: '/items/create',
    });
    expect(JSON.stringify(records)).not.toContain('not logged');
  });

  it('keeps concurrent requests apart', async () => {
    await Promise.all(
      ['r-1', 'r-2', 'r-3'].map((id) =>
        request(app.getHttpServer())
          .post('/items/create')
          .set('x-request-id', id)
          .send({ userId: `user-${id}` }),
      ),
    );
    const serviceLines = records.filter((r) => r.context === 'api.create.item');
    expect(serviceLines).toHaveLength(3);
    for (const line of serviceLines) {
      expect(line.user).toBe(`user-${line.requestId}`);
    }
  });
});
