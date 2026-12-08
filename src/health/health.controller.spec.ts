import { HealthController } from './health.controller';

function fakeResponse() {
  const res: any = {};
  res.status = jest.fn((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.json = jest.fn((body: any) => {
    res.body = body;
    return res;
  });
  return res;
}

describe('HealthController', () => {
  it('live answers 200 without calling any check', () => {
    const healthService = { readiness: jest.fn() } as any;
    const res = fakeResponse();
    new HealthController(healthService).live(res);
    expect(res.statusCode).toBe(200);
    expect(res.body.result).toEqual({ healthy: true });
    expect(healthService.readiness).not.toHaveBeenCalled();
  });

  it('ready answers 200 when healthy', async () => {
    const result = { healthy: true, checks: [] };
    const res = fakeResponse();
    await new HealthController({
      readiness: jest.fn().mockResolvedValue(result),
    } as any).ready(res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      id: 'api.health.ready',
      responseCode: 200,
      params: { status: 'successful' },
      result,
    });
  });

  it('ready answers 503 with the failed checks when not healthy', async () => {
    const result = {
      healthy: false,
      checks: [{ name: 'postgres', healthy: false, error: 'TIMEOUT' }],
    };
    const res = fakeResponse();
    await new HealthController({
      readiness: jest.fn().mockResolvedValue(result),
    } as any).ready(res);
    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({
      id: 'api.health.ready',
      responseCode: 503,
      params: { status: 'failed', err: 'SERVICE_UNAVAILABLE' },
      result,
    });
  });
});
