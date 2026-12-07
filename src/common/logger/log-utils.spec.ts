import {
  normaliseError,
  redact,
  safeStringify,
  stripQuery,
  toUserField,
} from './log-utils';

describe('log-utils', () => {
  describe('normaliseError', () => {
    it('keeps name, message and stack of an Error (JSON.stringify would give {})', () => {
      const result = normaliseError(new Error('connect ECONNREFUSED')) as any;
      expect(result.name).toBe('Error');
      expect(result.message).toBe('connect ECONNREFUSED');
      expect(result.stack).toContain('connect ECONNREFUSED');
      expect(JSON.stringify(new Error('x'))).toBe('{}');
    });

    it('keeps short string codes unchanged', () => {
      expect(normaliseError('NOT_FOUND')).toBe('NOT_FOUND');
    });

    it('returns undefined for missing errors', () => {
      expect(normaliseError(undefined)).toBeUndefined();
      expect(normaliseError(null)).toBeUndefined();
    });

    it('records upstream status and URL of an axios error, never headers or body', () => {
      const error: any = new Error('Request failed with status code 502');
      error.isAxiosError = true;
      error.config = {
        method: 'post',
        url: 'https://ai.example/request-questions?token=abc',
        headers: { Authorization: 'Bearer secret-token' },
        data: '{"userId":"u1"}',
      };
      error.response = { status: 502, data: { message: 'upstream down' } };

      const result = normaliseError(error) as any;
      expect(result.httpMethod).toBe('POST');
      expect(result.url).toBe('https://ai.example/request-questions');
      expect(result.httpStatus).toBe(502);
      expect(result.upstreamMessage).toBe('upstream down');
      const text = JSON.stringify(result);
      expect(text).not.toContain('secret-token');
      expect(text).not.toContain('userId');
    });

    it('keeps the Postgres code of a TypeORM error but not the query', () => {
      const error: any = new Error('duplicate key value');
      error.name = 'QueryFailedError';
      error.query = 'INSERT INTO x VALUES ($1)';
      error.parameters = ['secret'];
      error.driverError = {
        code: '23505',
        detail: 'Key (id)=(1) already exists.',
      };
      const result = normaliseError(error) as any;
      expect(result.dbCode).toBe('23505');
      expect(JSON.stringify(result)).not.toContain('INSERT INTO');
    });

    it('redacts plain objects passed as an error', () => {
      const result = normaliseError({ token: 'abc', reason: 'bad' }) as any;
      expect(result).toEqual({ token: '[REDACTED]', reason: 'bad' });
    });
  });

  describe('redact', () => {
    it('masks sensitive keys at any depth', () => {
      const result = redact({
        headers: { Authorization: 'Bearer x', 'x-api-key': 'k' },
        nested: { password: 'p', ok: 1 },
      });
      expect(result).toEqual({
        headers: { Authorization: '[REDACTED]', 'x-api-key': '[REDACTED]' },
        nested: { password: '[REDACTED]', ok: 1 },
      });
    });

    it('truncates long strings and survives circular references', () => {
      const value: any = { text: 'a'.repeat(5000) };
      value.self = value;
      const result = redact(value) as any;
      expect(result.text.length).toBeLessThan(2100);
      expect(result.self).toBe('[Circular]');
    });

    it('limits long arrays', () => {
      const result = redact(Array.from({ length: 60 }, (_, i) => i)) as any[];
      expect(result).toHaveLength(51);
      expect(result[50]).toBe('...[10 more items]');
    });
  });

  describe('toUserField', () => {
    it('keeps ids and takes only the id out of an object', () => {
      expect(toUserField('u-1')).toBe('u-1');
      expect(toUserField({ userId: 'u-2', totalScore: 9 })).toBe('u-2');
      expect(toUserField({ id: 'row-3', fileUrls: ['x'] })).toBe('row-3');
      expect(toUserField({ something: 'else' })).toBeUndefined();
      expect(toUserField('')).toBeUndefined();
    });
  });

  it('stripQuery removes the query string', () => {
    expect(stripQuery('/v1/tracking/x?userId=1')).toBe('/v1/tracking/x');
    expect(stripQuery('/v1/tracking/x')).toBe('/v1/tracking/x');
  });

  it('safeStringify never throws', () => {
    const value: any = { n: BigInt(5) };
    value.self = value;
    expect(() => safeStringify(value)).not.toThrow();
  });
});
