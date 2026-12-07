import axios, { AxiosAdapter } from 'axios';
import { installHttpClientLogging } from './http-client-logging';

function fakeLogger() {
  const calls: { level: string; message: string; fields: any }[] = [];
  return {
    calls,
    write: (level: string, message: string, fields: any) => {
      calls.push({ level, message, fields });
    },
  };
}

describe('installHttpClientLogging', () => {
  it('logs a successful call and returns the response unchanged', async () => {
    const adapter: AxiosAdapter = async (config) => ({
      data: { ok: true },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    });
    const instance = axios.create({ adapter });
    const logger = fakeLogger();
    installHttpClientLogging(logger as any, instance);

    const response = await instance.post(
      'https://registry.example/credentials/issue?x=1',
      { firstName: 'Asha' },
      { headers: { Authorization: 'Bearer secret-token' } },
    );

    expect(response.data).toEqual({ ok: true });
    expect(logger.calls).toHaveLength(1);
    expect(logger.calls[0].level).toBe('info');
    expect(logger.calls[0].fields).toMatchObject({
      context: 'http-client',
      httpMethod: 'POST',
      url: 'https://registry.example/credentials/issue',
      statusCode: 200,
    });
    const text = JSON.stringify(logger.calls);
    expect(text).not.toContain('secret-token');
    expect(text).not.toContain('Asha');
  });

  it('logs a failed call and re-throws the same error', async () => {
    const failure: any = new Error('Request failed with status code 503');
    failure.isAxiosError = true;
    const adapter: AxiosAdapter = async (config) => {
      failure.config = config;
      failure.response = { status: 503, data: {}, headers: {}, config };
      throw failure;
    };
    const instance = axios.create({ adapter });
    const logger = fakeLogger();
    installHttpClientLogging(logger as any, instance);

    await expect(instance.get('https://ai.example/x')).rejects.toBe(failure);
    expect(logger.calls[0].level).toBe('error');
    expect(logger.calls[0].fields.statusCode).toBe(503);
    expect(logger.calls[0].fields.error).toBe(failure);
  });
});
