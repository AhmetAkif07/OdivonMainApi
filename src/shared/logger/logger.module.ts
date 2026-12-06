import { Module } from '@nestjs/common';
import { LoggerModule as PinoLoggerModule } from 'nestjs-pino';
import { randomUUID } from 'crypto';
import { IncomingMessage, ServerResponse } from 'http';
import type { LevelWithSilent } from 'pino';
import { startTime, stdSerializers } from 'pino-http';

/** Successful requests slower than this threshold are still logged as warnings. */
export const SLOW_REQUEST_MS = 2_000;

export function resolveHttpLogLevel(
  res: Pick<ServerResponse, 'statusCode'> & { [startTime]?: number },
  err?: Error,
  now: number = Date.now(),
): LevelWithSilent {
  const status = res.statusCode ?? 200;
  if (err || status >= 500) {
    return 'error';
  }
  if (status >= 400) {
    return 'warn';
  }
  const startedAt = res[startTime];
  if (typeof startedAt === 'number' && now - startedAt > SLOW_REQUEST_MS) {
    return 'warn';
  }
  if (process.env.LOG_ALL_REQUESTS === 'true') {
    return 'info';
  }
  // Per-request traffic is recorded to Cloudflare Analytics Engine (`odivon_api_traffic`);
  // suppressing routine 2xx/3xx JSON logs protects Workers CPU and the 20M/mo Workers Logs quota.
  return 'silent';
}

@Module({
  imports: [
    PinoLoggerModule.forRoot({
      pinoHttp: {
        genReqId: (req: IncomingMessage, res: ServerResponse) => {
          const existing = req.headers['x-request-id'];
          const id = typeof existing === 'string' && existing.length > 0 ? existing : randomUUID();
          res.setHeader('x-request-id', id);
          return id;
        },
        customLogLevel: (_req: IncomingMessage, res: ServerResponse, err?: Error) =>
          resolveHttpLogLevel(res, err),
        wrapSerializers: false,
        redact: {
          paths: [
            'req.headers.authorization',
            'req.headers.Authorization',
            'req.headers.cookie',
            'req.body.password',
            'password',
            'FIREBASE_PRIVATE_KEY',
          ],
          censor: '[REDACTED]',
        },
        serializers: {
          req(req: { method?: string; url?: string; id?: unknown }) {
            return {
              method: req.method,
              url: req.url,
              requestId: req.id,
            };
          },
          res(res: { statusCode?: number }) {
            return {
              statusCode: res.statusCode,
            };
          },
          err: stdSerializers.err,
        },
        transport:
          process.env.NODE_ENV !== 'production'
            ? { target: 'pino-pretty', options: { singleLine: true, colorize: true } }
            : undefined,
      },
    }),
  ],
})
export class LoggerModule {}
