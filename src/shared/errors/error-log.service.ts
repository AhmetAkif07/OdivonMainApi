import { Injectable, Logger } from '@nestjs/common';
import { FirebaseService } from '../firebase/firebase.service';
import { ROOT_COLLECTION } from '../firebase/firestore-path';
import { opsDatabase, opsId, opsValue } from '../ops-db/ops-db';

export interface RecordErrorInput {
  requestId?: string;
  method: string;
  path: string;
  status: number;
  code: string;
  message: string;
  stack?: string;
  uid?: string;
  tenantId?: string;
  module?: string;
  clientVersion?: string;
  userAgent?: string;
}

export interface PlatformErrorLogDoc extends RecordErrorInput {
  id: string;
  createdAt: string;
}

/** D1 column ↔ document field (migrations/ops/0001). */
export const ERROR_LOG_COLUMNS: [string, keyof PlatformErrorLogDoc][] = [
  ['id', 'id'],
  ['created_at', 'createdAt'],
  ['request_id', 'requestId'],
  ['method', 'method'],
  ['path', 'path'],
  ['status', 'status'],
  ['code', 'code'],
  ['message', 'message'],
  ['stack', 'stack'],
  ['uid', 'uid'],
  ['tenant_id', 'tenantId'],
  ['module', 'module'],
  ['client_version', 'clientVersion'],
  ['user_agent', 'userAgent'],
];
const INSERT_ERROR_LOG = `INSERT OR IGNORE INTO error_logs (${ERROR_LOG_COLUMNS.map(([column]) => column).join(', ')}) VALUES (${ERROR_LOG_COLUMNS.map(() => '?').join(', ')})`;

/** A D1 row back as the document shape the panel reads (NULL columns left out). */
export function errorLogFromRow(row: Record<string, unknown>): PlatformErrorLogDoc {
  const doc: Record<string, unknown> = {};
  for (const [column, key] of ERROR_LOG_COLUMNS) if (row[column] !== null && row[column] !== undefined) doc[key] = row[column];
  return doc as unknown as PlatformErrorLogDoc;
}

@Injectable()
export class ErrorLogService {
  private readonly logger = new Logger(ErrorLogService.name);
  // Key: `${path}:${code}:${message}` -> timestamp ms
  private static readonly throttleMap = new Map<string, number>();
  private static readonly THROTTLE_MS = 60_000;

  constructor(private readonly firebase: FirebaseService) {}

  async record(input: RecordErrorInput): Promise<void> {
    try {
      const now = Date.now();
      const throttleKey = `${input.path}:${input.code}:${input.message.slice(0, 100)}`;
      const lastLogged = ErrorLogService.throttleMap.get(throttleKey);

      if (lastLogged && now - lastLogged < ErrorLogService.THROTTLE_MS) {
        return; // Throttled
      }
      ErrorLogService.throttleMap.set(throttleKey, now);

      // Clean old entries in map if it grows large
      if (ErrorLogService.throttleMap.size > 500) {
        for (const [key, time] of ErrorLogService.throttleMap.entries()) {
          if (now - time > ErrorLogService.THROTTLE_MS) {
            ErrorLogService.throttleMap.delete(key);
          }
        }
      }

      const createdAt = new Date().toISOString();
      const logDoc: PlatformErrorLogDoc = {
        id: opsId(),
        requestId: input.requestId || 'unknown',
        method: input.method,
        path: input.path.split('?')[0] || input.path, // Clean query params
        status: input.status,
        code: input.code,
        message: input.message,
        stack: input.stack ? input.stack.slice(0, 4096) : undefined,
        uid: input.uid,
        tenantId: input.tenantId,
        module: input.module,
        clientVersion: input.clientVersion,
        userAgent: input.userAgent ? input.userAgent.slice(0, 500) : undefined,
        createdAt,
      };

      const ops = opsDatabase();
      if (ops) {
        try {
          await ops.prepare(INSERT_ERROR_LOG).bind(...ERROR_LOG_COLUMNS.map(([, key]) => opsValue(logDoc[key]))).run();
          return;
        } catch (error) {
          // D1 unavailable (or its schema not applied yet): keep the entry in Firestore instead.
          this.logger.warn(`Error log not written to D1, using Firestore: ${(error as Error).message}`);
        }
      }

      // Never fall back to Firestore when Firestore's own quota is exhausted.
      if (input.code === 'FIRESTORE_QUOTA_EXCEEDED') {
        return;
      }

      // Filter undefined
      const cleanDoc = Object.fromEntries(
        Object.entries(logDoc).filter(([, val]) => val !== undefined),
      );

      await this.firebase.db.collection(ROOT_COLLECTION.platformErrorLogs).doc(logDoc.id).set(cleanDoc);
    } catch (err) {
      // Fire-and-forget: logging should not crash request handling
      this.logger.error('Failed to record platform error log', err as Error);
    }
  }

  /** Deletes entries older than `days` from D1 and from the Firestore entries written before it. */
  async purgeOlderThan(days = 30): Promise<number> {
    const threshold = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    let purged = 0;
    const ops = opsDatabase();
    if (ops) {
      try {
        const result = await ops.prepare('DELETE FROM error_logs WHERE created_at < ?').bind(threshold).run();
        purged += result.meta?.changes ?? 0;
      } catch (err) {
        this.logger.error('Failed to purge old error logs in D1', err as Error);
      }
    }
    return purged + (await this.purgeFirestore(threshold));
  }

  private async purgeFirestore(threshold: string): Promise<number> {
    try {
      const snapshot = await this.firebase.db
        .collection(ROOT_COLLECTION.platformErrorLogs)
        .where('createdAt', '<', threshold)
        .limit(200)
        .get();

      if (snapshot.empty) return 0;

      const batch = this.firebase.db.batch();
      snapshot.docs.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();

      return snapshot.docs.length;
    } catch (err) {
      this.logger.error('Failed to purge old platform error logs', err as Error);
      return 0;
    }
  }
}
