import { randomUUID } from 'crypto';
import { runInBackground } from '../http/background';

/**
 * Minimal Sentry client (envelope API over fetch, no SDK) so it runs the same on Node and on the
 * Cloudflare Worker. Off unless SENTRY_DSN is set. Only server errors are sent; never request
 * bodies, headers or query strings.
 */

export interface SentryReport {
  error: unknown;
  /** Extra searchable fields: tenantId, module, requestId, job … */
  tags?: Record<string, string | undefined>;
  userId?: string;
  request?: { method: string; path: string };
}

interface Dsn {
  key: string;
  host: string;
  projectId: string;
}

export function parseDsn(dsn: string | undefined): Dsn | null {
  if (!dsn) return null;
  try {
    const url = new URL(dsn.trim());
    const projectId = url.pathname.replace(/^\/+|\/+$/g, '');
    if (!url.username || !projectId) return null;
    return { key: url.username, host: url.host, projectId };
  } catch {
    return null;
  }
}

/** V8 stack → Sentry frames (oldest call first). */
export function parseStack(stack: string | undefined) {
  if (!stack) return [];
  const frames = [];
  for (const line of stack.split('\n').slice(1)) {
    const m = line.match(/^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/);
    if (!m) continue;
    frames.push({
      function: m[1] || '?',
      filename: m[2],
      lineno: Number(m[3]),
      colno: Number(m[4]),
      in_app: !m[2].includes('node_modules'),
    });
  }
  return frames.reverse().slice(-50);
}

export function buildEvent(report: SentryReport, now = new Date()) {
  const err = report.error instanceof Error ? report.error : new Error(String(report.error));
  const tags = Object.fromEntries(Object.entries(report.tags ?? {}).filter(([, v]) => !!v)) as Record<string, string>;
  return {
    event_id: randomUUID().replace(/-/g, ''),
    timestamp: now.getTime() / 1000,
    platform: 'node',
    level: 'error',
    logger: 'odivon-mainapi',
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'production',
    release: process.env.SENTRY_RELEASE || undefined,
    server_name: 'mainapi',
    exception: {
      values: [{ type: err.name || 'Error', value: err.message.slice(0, 1000), stacktrace: { frames: parseStack(err.stack) } }],
    },
    tags,
    ...(report.userId ? { user: { id: report.userId } } : {}),
    ...(report.request ? { request: { method: report.request.method, url: report.request.path.split('?')[0] } } : {}),
  };
}

export async function sendToSentry(report: SentryReport, fetcher: typeof fetch = fetch): Promise<boolean> {
  const dsn = parseDsn(process.env.SENTRY_DSN);
  if (!dsn) return false;
  const event = buildEvent(report);
  const envelope = [
    JSON.stringify({ event_id: event.event_id, sent_at: new Date().toISOString() }),
    JSON.stringify({ type: 'event' }),
    JSON.stringify(event),
  ].join('\n');
  try {
    const response = await fetcher(`https://${dsn.host}/api/${dsn.projectId}/envelope/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=odivon-mainapi/1.0, sentry_key=${dsn.key}`,
      },
      body: envelope,
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Fire and forget; kept alive after the response on the Worker. Never throws. */
export function reportError(report: SentryReport): void {
  if (!process.env.SENTRY_DSN) return;
  void runInBackground(sendToSentry(report).catch(() => false));
}
