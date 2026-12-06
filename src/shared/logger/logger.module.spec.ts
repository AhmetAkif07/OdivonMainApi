import { startTime } from 'pino-http';
import { resolveHttpLogLevel, SLOW_REQUEST_MS } from './logger.module';

describe('resolveHttpLogLevel', () => {
  const originalLogAll = process.env.LOG_ALL_REQUESTS;

  afterEach(() => {
    if (originalLogAll === undefined) {
      delete process.env.LOG_ALL_REQUESTS;
    } else {
      process.env.LOG_ALL_REQUESTS = originalLogAll;
    }
  });

  it('silences fast 2xx and 3xx responses by default', () => {
    delete process.env.LOG_ALL_REQUESTS;
    const now = 10_000;
    expect(resolveHttpLogLevel({ statusCode: 200, [startTime]: now - 120 }, undefined, now)).toBe('silent');
    expect(resolveHttpLogLevel({ statusCode: 304, [startTime]: now - SLOW_REQUEST_MS }, undefined, now)).toBe('silent');
  });

  it('logs slow 2xx responses (>2000ms) as warn', () => {
    const now = 10_000;
    expect(resolveHttpLogLevel({ statusCode: 200, [startTime]: now - (SLOW_REQUEST_MS + 1) }, undefined, now)).toBe(
      'warn',
    );
  });

  it('logs 4xx responses as warn and 5xx or errors as error', () => {
    const now = 10_000;
    expect(resolveHttpLogLevel({ statusCode: 401, [startTime]: now - 5 }, undefined, now)).toBe('warn');
    expect(resolveHttpLogLevel({ statusCode: 429, [startTime]: now - 5 }, undefined, now)).toBe('warn');
    expect(resolveHttpLogLevel({ statusCode: 503, [startTime]: now - 5 }, undefined, now)).toBe('error');
    expect(resolveHttpLogLevel({ statusCode: 200, [startTime]: now - 5 }, new Error('boom'), now)).toBe('error');
  });

  it('allows opting into verbose 2xx logging via LOG_ALL_REQUESTS=true', () => {
    process.env.LOG_ALL_REQUESTS = 'true';
    const now = 10_000;
    expect(resolveHttpLogLevel({ statusCode: 200, [startTime]: now - 10 }, undefined, now)).toBe('info');
  });
});
