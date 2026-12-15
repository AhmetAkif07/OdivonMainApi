import { Injectable, Logger } from '@nestjs/common';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { ROOT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { adoptAuditCollection, mergeAuditLogs, queryAuditLogs, writeAuditLog } from '../../../shared/audit/audit-log-store';

export type AuditTargetType = 'tenant' | 'user' | 'payment' | 'demo' | 'pricing' | 'crm' | 'release' | 'backend' | 'aiResearchRun' | 'aiLead' | 'sales' | 'contract' | 'partner';

export interface RecordPlatformAuditInput {
  adminUid: string;
  adminEmail: string;
  action: string;
  targetType: AuditTargetType;
  tenantId?: string;
  targetId: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
  requestId?: string;
}

export interface PlatformAuditLogDoc extends RecordPlatformAuditInput {
  id: string;
  createdAt: string;
}

export interface ListAuditQueryDto {
  adminUid?: string;
  tenantId?: string;
  action?: string;
  targetType?: AuditTargetType;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

const REDACTED_KEYS = new Set(['password', 'newPassword', 'token', 'resetLink', 'cardToken', 'secret']);

function sanitizeAuditFields(obj?: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!obj) return null;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (REDACTED_KEYS.has(key)) {
      result[key] = '[REDACTED]';
    } else {
      result[key] = value;
    }
  }
  return result;
}

@Injectable()
export class PlatformAuditService {
  private readonly logger = new Logger(PlatformAuditService.name);

  constructor(private readonly firebase: FirebaseService) {}

  private collection() {
    return this.firebase.db.collection(ROOT_COLLECTION.platformAuditLogs);
  }

  async record(input: RecordPlatformAuditInput): Promise<void> {
    try {
      const createdAt = new Date().toISOString();

      const doc: Omit<PlatformAuditLogDoc, 'id'> = {
        adminUid: input.adminUid,
        adminEmail: input.adminEmail,
        action: input.action,
        targetType: input.targetType,
        tenantId: input.tenantId,
        targetId: input.targetId,
        before: sanitizeAuditFields(input.before),
        after: sanitizeAuditFields(input.after),
        reason: input.reason ?? null,
        requestId: input.requestId ?? 'unknown',
        createdAt,
      };

      const cleanDoc = Object.fromEntries(
        Object.entries(doc).filter(([, v]) => v !== undefined),
      );

      await writeAuditLog(this.collection(), ROOT_COLLECTION.platformAuditLogs, input.tenantId ?? null, cleanDoc);
    } catch (err) {
      this.logger.error(`Failed to record platform audit for ${input.action}`, err as Error);
    }
  }

  async list(query: ListAuditQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));

    const d1Filter = {
      tenantId: query.tenantId,
      actorId: query.adminUid,
      entity: query.targetType,
      action: query.action,
      from: query.from,
      to: query.to,
    };

    if (await adoptAuditCollection(this.collection(), ROOT_COLLECTION.platformAuditLogs)) {
      const fromD1 = await queryAuditLogs(ROOT_COLLECTION.platformAuditLogs, d1Filter);
      if (fromD1) {
        const docs = fromD1 as unknown as PlatformAuditLogDoc[];
        const total = docs.length;
        const offset = (page - 1) * pageSize;
        return {
          items: docs.slice(offset, offset + pageSize),
          total,
          page,
          pageSize,
          totalPages: Math.ceil(total / pageSize),
        };
      }
    }

    let q: FirebaseFirestore.Query = this.collection();

    if (query.tenantId) {
      q = q.where('tenantId', '==', query.tenantId);
    }
    if (query.adminUid) {
      q = q.where('adminUid', '==', query.adminUid);
    }
    if (query.targetType) {
      q = q.where('targetType', '==', query.targetType);
    }
    if (query.action) {
      q = q.where('action', '==', query.action);
    }

    // Fallback when D1 is absent: Firestore entries merged with any D1 rows.
    const [snapshot, fresh] = await Promise.all([q.get(), queryAuditLogs(ROOT_COLLECTION.platformAuditLogs, d1Filter)]);
    let docs = mergeAuditLogs((fresh ?? []) as unknown as PlatformAuditLogDoc[], snapshot.docs.map((d) => d.data() as PlatformAuditLogDoc));

    // In-memory date filtering & sorting to avoid index blowup
    if (query.from) {
      docs = docs.filter((d) => d.createdAt >= query.from!);
    }
    if (query.to) {
      docs = docs.filter((d) => d.createdAt <= query.to!);
    }

    docs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const total = docs.length;
    const offset = (page - 1) * pageSize;
    const items = docs.slice(offset, offset + pageSize);

    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async listByTenant(tenantId: string, limit = 25): Promise<PlatformAuditLogDoc[]> {
    if (await adoptAuditCollection(this.collection(), ROOT_COLLECTION.platformAuditLogs)) {
      const fromD1 = await queryAuditLogs(ROOT_COLLECTION.platformAuditLogs, { tenantId, limit });
      if (fromD1) return (fromD1 as unknown as PlatformAuditLogDoc[]).slice(0, limit);
    }
    const [snapshot, fresh] = await Promise.all([
      this.collection().where('tenantId', '==', tenantId).limit(limit * 2).get(),
      queryAuditLogs(ROOT_COLLECTION.platformAuditLogs, { tenantId, limit }),
    ]);
    return mergeAuditLogs(
      (fresh ?? []) as unknown as PlatformAuditLogDoc[],
      snapshot.docs.map((d) => d.data() as PlatformAuditLogDoc),
    ).slice(0, limit);
  }
}
