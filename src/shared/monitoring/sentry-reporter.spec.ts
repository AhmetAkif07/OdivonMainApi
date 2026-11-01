import { buildEvent, parseDsn, parseStack, sendToSentry } from './sentry-reporter';

describe('sentry reporter', () => {
  const OLD = process.env.SENTRY_DSN;
  afterEach(() => {
    process.env.SENTRY_DSN = OLD;
  });

  it('parses a DSN', () => {
    expect(parseDsn('https://abc123@o42.ingest.de.sentry.io/4507')).toEqual({ key: 'abc123', host: 'o42.ingest.de.sentry.io', projectId: '4507' });
    expect(parseDsn('')).toBeNull();
    expect(parseDsn('not a url')).toBeNull();
  });

  it('turns a stack into frames, oldest first', () => {
    const frames = parseStack('Error: x\n    at inner (/app/dist/a.js:10:5)\n    at /app/node_modules/b.js:3:1');
    expect(frames.map((f) => f.lineno)).toEqual([3, 10]);
    expect(frames[1].function).toBe('inner');
    expect(frames[0].in_app).toBe(false);
  });

  it('drops the query string and empty tags', () => {
    const event = buildEvent({ error: new Error('boom'), tags: { tenantId: 't1', job: undefined }, request: { method: 'GET', path: '/api/v1/x?token=secret' } });
    expect(event.request?.url).toBe('/api/v1/x');
    expect(event.tags).toEqual({ tenantId: 't1' });
    expect(event.exception.values[0].value).toBe('boom');
  });

  it('posts an envelope to the DSN host', async () => {
    process.env.SENTRY_DSN = 'https://k1@o1.ingest.sentry.io/99';
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    expect(await sendToSentry({ error: new Error('x') }, fetcher)).toBe(true);
    expect(calls[0].url).toBe('https://o1.ingest.sentry.io/api/99/envelope/');
    expect(String((calls[0].init.headers as Record<string, string>)['X-Sentry-Auth'])).toContain('sentry_key=k1');
    expect(String(calls[0].init.body).split('\n')).toHaveLength(3);
  });

  it('does nothing without a DSN', async () => {
    delete process.env.SENTRY_DSN;
    expect(await sendToSentry({ error: new Error('x') })).toBe(false);
  });
});
