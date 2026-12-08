import { DB_CHECK_TIMEOUT_MS, HealthService } from './health.service';

function fakeDataSource(behaviour: 'ok' | 'fail' | 'hang' | 'uninitialised') {
  return {
    isInitialized: behaviour !== 'uninitialised',
    query: jest.fn(() => {
      if (behaviour === 'ok') return Promise.resolve([{ '?column?': 1 }]);
      if (behaviour === 'fail')
        return Promise.reject(new Error('connect ECONNREFUSED 10.0.0.5:5432'));
      return new Promise(() => undefined); // never answers
    }),
  } as any;
}

function fakeKafka(status: any) {
  return { getHealthStatus: jest.fn(() => status) } as any;
}

const kafkaOk = fakeKafka({
  enabled: true,
  producerConnected: true,
  lastPublish: { ok: true, at: 't' },
});

describe('HealthService.readiness', () => {
  it('is healthy when both databases answer', async () => {
    const service = new HealthService(
      fakeDataSource('ok'),
      fakeDataSource('ok'),
      kafkaOk,
    );
    const result = await service.readiness();
    expect(result.healthy).toBe(true);
    expect(result.checks.map((c) => [c.name, c.healthy])).toEqual([
      ['postgres', true],
      ['telemetry-postgres', true],
      ['kafka', true],
    ]);
  });

  it('is not healthy when one database fails, and names it without leaking details', async () => {
    const service = new HealthService(
      fakeDataSource('ok'),
      fakeDataSource('fail'),
      kafkaOk,
    );
    const result = await service.readiness();
    expect(result.healthy).toBe(false);
    const telemetry = result.checks.find(
      (c) => c.name === 'telemetry-postgres',
    );
    expect(telemetry).toMatchObject({ healthy: false, error: 'UNAVAILABLE' });
    expect(JSON.stringify(result)).not.toContain('10.0.0.5');
  });

  it('is not healthy when a connection was never initialised', async () => {
    const service = new HealthService(
      fakeDataSource('uninitialised'),
      fakeDataSource('ok'),
      kafkaOk,
    );
    expect((await service.readiness()).healthy).toBe(false);
  });

  describe('with a database that never answers', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('answers after the timeout instead of hanging, and reuses the pending query', async () => {
      const hanging = fakeDataSource('hang');
      const service = new HealthService(fakeDataSource('ok'), hanging, kafkaOk);

      const first = service.readiness();
      await jest.advanceTimersByTimeAsync(DB_CHECK_TIMEOUT_MS);
      const result = await first;
      expect(result.healthy).toBe(false);
      expect(
        result.checks.find((c) => c.name === 'telemetry-postgres')?.error,
      ).toBe('TIMEOUT');

      const second = service.readiness();
      await jest.advanceTimersByTimeAsync(DB_CHECK_TIMEOUT_MS);
      await second;
      // The first query is still pending, so no second connection was taken.
      expect(hanging.query).toHaveBeenCalledTimes(1);
    });
  });

  describe('Kafka (information only)', () => {
    const ready = async (kafkaStatus: any) =>
      new HealthService(
        fakeDataSource('ok'),
        fakeDataSource('ok'),
        fakeKafka(kafkaStatus),
      ).readiness();

    it('does not make the service unready when the producer never connected', async () => {
      const result = await ready({ enabled: true, producerConnected: false });
      expect(result.healthy).toBe(true);
      expect(result.checks.find((c) => c.name === 'kafka')).toMatchObject({
        healthy: false,
        affectsReadiness: false,
        status: 'producer-not-connected',
      });
    });

    it('reports a failed last publish', async () => {
      const result = await ready({
        enabled: true,
        producerConnected: true,
        lastPublish: { ok: false, at: 't', error: 'KafkaJSNonRetriableError' },
      });
      expect(result.healthy).toBe(true);
      expect(result.checks.find((c) => c.name === 'kafka')?.status).toBe(
        'last-publish-failed',
      );
    });

    it('reports disabled Kafka as healthy', async () => {
      const result = await ready({ enabled: false, producerConnected: false });
      expect(result.checks.find((c) => c.name === 'kafka')).toMatchObject({
        healthy: true,
        status: 'disabled',
      });
    });
  });
});
