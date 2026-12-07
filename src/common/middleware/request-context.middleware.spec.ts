import { EventEmitter } from 'events';
import { RequestContextMiddleware } from './request-context.middleware';
import { getRequestContext } from '../logger/request-context';

function fakeLogger() {
  const calls: { level: string; message: string; fields: any }[] = [];
  return {
    calls,
    write: (level: string, message: string, fields: any) => {
      calls.push({ level, message, fields });
    },
  };
}

function fakeRequest(
  headers: Record<string, string> = {},
  url = '/v1/tracking/content/create',
) {
  return {
    method: 'POST',
    originalUrl: `${url}?userId=abc`,
    url,
    baseUrl: '',
    headers,
    route: { path: url },
  } as any;
}

function fakeResponse() {
  const res: any = new EventEmitter();
  res.headers = {};
  res.statusCode = 200;
  res.writableFinished = true;
  res.setHeader = (name: string, value: string) => {
    res.headers[name.toLowerCase()] = value;
  };
  res.getHeader = (name: string) => res.headers[name.toLowerCase()];
  return res;
}

describe('RequestContextMiddleware', () => {
  it('generates a request id, returns it and makes it available to the handler', () => {
    const logger = fakeLogger();
    const middleware = new RequestContextMiddleware(logger as any);
    const req = fakeRequest({ tenantid: 'tenant-1' });
    const res = fakeResponse();
    let seen: any;

    middleware.use(req, res, () => {
      seen = getRequestContext();
    });

    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen.requestId).toBe(res.headers['x-request-id']);
    expect(seen.tenantId).toBe('tenant-1');
  });

  it('reuses a valid incoming X-Request-Id and rejects an invalid one', () => {
    const logger = fakeLogger();
    const middleware = new RequestContextMiddleware(logger as any);

    const res1 = fakeResponse();
    middleware.use(
      fakeRequest({ 'x-request-id': 'abc-123' }),
      res1,
      () => undefined,
    );
    expect(res1.headers['x-request-id']).toBe('abc-123');

    const res2 = fakeResponse();
    middleware.use(
      fakeRequest({ 'x-request-id': 'bad id\n{"level":"error"}' }),
      res2,
      () => undefined,
    );
    expect(res2.headers['x-request-id']).not.toContain('bad id');
  });

  it('writes one access-log line on finish, without the query string', () => {
    const logger = fakeLogger();
    const middleware = new RequestContextMiddleware(logger as any);
    const res = fakeResponse();
    middleware.use(fakeRequest({ tenantid: 't' }), res, () => undefined);

    res.statusCode = 201;
    res.emit('finish');
    res.emit('close');

    expect(logger.calls).toHaveLength(1);
    const [call] = logger.calls;
    expect(call.level).toBe('info');
    expect(call.message).toBe('POST /v1/tracking/content/create 201');
    expect(call.fields).toMatchObject({
      context: 'http',
      type: 'access',
      statusCode: 201,
      path: '/v1/tracking/content/create',
      route: '/v1/tracking/content/create',
    });
    expect(typeof call.fields.durationMs).toBe('number');
    expect(JSON.stringify(call)).not.toContain('userId=abc');
  });

  it.each([
    [500, 'error'],
    [404, 'warn'],
    [400, 'warn'],
    [200, 'info'],
  ])('logs status %s at %s level', (status, level) => {
    const logger = fakeLogger();
    const middleware = new RequestContextMiddleware(logger as any);
    const res = fakeResponse();
    middleware.use(fakeRequest(), res, () => undefined);
    res.statusCode = status;
    res.emit('finish');
    expect(logger.calls[0].level).toBe(level);
  });

  it('logs the root and telemetry endpoints at debug level', () => {
    const logger = fakeLogger();
    const middleware = new RequestContextMiddleware(logger as any);
    const res = fakeResponse();
    middleware.use(
      fakeRequest({}, '/v1/tracking/telemetry'),
      res,
      () => undefined,
    );
    res.emit('finish');
    expect(logger.calls[0].level).toBe('debug');
  });

  it('logs a client disconnect before the response finished', () => {
    const logger = fakeLogger();
    const middleware = new RequestContextMiddleware(logger as any);
    const res = fakeResponse();
    res.writableFinished = false;
    middleware.use(fakeRequest(), res, () => undefined);
    res.emit('close');
    expect(logger.calls[0].level).toBe('warn');
    expect(logger.calls[0].fields.aborted).toBe(true);
  });
});
