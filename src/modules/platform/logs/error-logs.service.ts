import { Injectable } from '@nestjs/common';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { ROOT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { errorLogFromRow, PlatformErrorLogDoc } from '../../../shared/errors/error-log.service';
import { opsDatabase, OpsDatabase, OpsValue } from '../../../shared/ops-db/ops-db';

/** Entries are purged after 30 days: older Firestore entries never need merging. */
const LEGACY_DAYS = 30;
/** How long "Firestore holds no recent entries" is trusted before it is checked again. */
const LEGACY_CHECK_MS = 10 * 60_000;
/** Rows merged in memory while old Firestore entries still exist. */
const MERGE_LIMIT = 5000;

export interface QueryErrorLogsDto {
  from?: string;
  to?: string;
  status?: string;
  path?: string;
  code?: string;
  q?: string;
  page?: string;
  pageSize?: string;
}

/** WHERE clause for the panel filters; same semantics as the in-memory filter below. */
export function errorLogWhere(query: QueryErrorLogsDto): { sql: string; values: OpsValue[] } {
  const parts: string[] = [];
  const values: OpsValue[] = [];
  if (query.status) {
    parts.push('status = ?');
    values.push(Number(query.status));
  }
  if (query.code) {
    parts.push('code = ?');
    values.push(query.code);
  }
  if (query.from) {
    parts.push('created_at >= ?');
    values.push(query.from);
  }
  if (query.to) {
    parts.push('created_at <= ?');
    values.push(query.to);
  }
  if (query.path) {
    parts.push("instr(lower(coalesce(path, '')), ?) > 0");
    values.push(query.path.toLowerCase());
  }
  if (query.q) {
    const needle = query.q.toLowerCase();
    parts.push(
      "(instr(lower(coalesce(message, '')), ?) > 0 OR instr(lower(coalesce(path, '')), ?) > 0 OR instr(lower(coalesce(code, '')), ?) > 0 OR instr(lower(coalesce(request_id, '')), ?) > 0)",
    );
    values.push(needle, needle, needle, needle);
  }
  return { sql: parts.length ? ` WHERE ${parts.join(' AND ')}` : '', values };
}

/**
 * Platform error logs. New entries are in D1 (shared/ops-db); entries written to Firestore before
 * the move are merged in until the 30-day purge has removed them, then D1 alone answers with SQL
 * filters and paging. Without D1 everything is read from Firestore as before.
 */
@Injectable()
export class PlatformErrorLogsService {
  private legacyCheckedAt = 0;
  private legacyEmpty = false;

  constructor(private readonly firebase: FirebaseService) {}

  private collection() {
    return this.firebase.db.collection(ROOT_COLLECTION.platformErrorLogs);
  }

  async list(query: QueryErrorLogsDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const ops = opsDatabase();
    if (!ops) return this.paginate(await this.listFirestore(query), page, pageSize);

    const where = errorLogWhere(query);
    if (!(await this.hasLegacy())) {
      const [count, rows] = await Promise.all([
        ops.prepare(`SELECT COUNT(*) AS n FROM error_logs${where.sql}`).bind(...where.values).first<{ n: number }>(),
        ops
          .prepare(`SELECT * FROM error_logs${where.sql} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
          .bind(...where.values, pageSize, (page - 1) * pageSize)
          .all(),
      ]);
      const total = Number(count?.n ?? 0);
      return { items: rows.results.map(errorLogFromRow), total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
    }
    const [fresh, legacy] = await Promise.all([this.d1Items(ops, where), this.listFirestore(query)]);
    return this.paginate([...fresh, ...legacy], page, pageSize);
  }

  private async d1Items(ops: OpsDatabase, where: { sql: string; values: OpsValue[] }) {
    const rows = await ops
      .prepare(`SELECT * FROM error_logs${where.sql} ORDER BY created_at DESC LIMIT ?`)
      .bind(...where.values, MERGE_LIMIT)
      .all();
    return rows.results.map(errorLogFromRow);
  }

  /** Whether Firestore still holds entries from the last LEGACY_DAYS (checked every 10 minutes). */
  private async hasLegacy(now = Date.now()): Promise<boolean> {
    if (now - this.legacyCheckedAt < LEGACY_CHECK_MS) return !this.legacyEmpty;
    const since = new Date(now - LEGACY_DAYS * 86_400_000).toISOString();
    const snapshot = await this.collection().where('createdAt', '>=', since).limit(1).get();
    this.legacyEmpty = snapshot.empty;
    this.legacyCheckedAt = now;
    return !snapshot.empty;
  }

  private paginate(all: PlatformErrorLogDoc[], page: number, pageSize: number) {
    const items = [...all].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const total = items.length;
    const offset = (page - 1) * pageSize;
    return { items: items.slice(offset, offset + pageSize), total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
  }

  /** The Firestore entries matching the filters (all of them: filtered and sorted in memory). */
  private async listFirestore(query: QueryErrorLogsDto): Promise<PlatformErrorLogDoc[]> {
    let q: FirebaseFirestore.Query = this.collection();

    if (query.status) {
      q = q.where('status', '==', Number(query.status));
    }
    if (query.code) {
      q = q.where('code', '==', query.code);
    }

    const snapshot = await q.get();
    let items = snapshot.docs.map((d) => d.data() as PlatformErrorLogDoc);

    if (query.from) {
      items = items.filter((l) => l.createdAt >= query.from!);
    }
    if (query.to) {
      items = items.filter((l) => l.createdAt <= query.to!);
    }
    if (query.path) {
      const p = query.path.toLowerCase();
      items = items.filter((l) => l.path?.toLowerCase().includes(p));
    }
    if (query.q) {
      const needle = query.q.toLowerCase();
      items = items.filter(
        (l) =>
          l.message?.toLowerCase().includes(needle) ||
          l.path?.toLowerCase().includes(needle) ||
          l.code?.toLowerCase().includes(needle) ||
          l.requestId?.toLowerCase().includes(needle),
      );
    }

    return items;
  }

  async getSummary(hours = 24) {
    const threshold = new Date(Date.now() - hours * 3600 * 1000).toISOString();
    let totalErrors = 0;
    const pathCounts = new Map<string, number>();
    const codeCounts = new Map<string, number>();
    const add = (map: Map<string, number>, key: string, count: number) => map.set(key, (map.get(key) || 0) + count);

    const ops = opsDatabase();
    if (ops) {
      const [total, paths, codes] = await Promise.all([
        ops.prepare('SELECT COUNT(*) AS n FROM error_logs WHERE created_at >= ?').bind(threshold).first<{ n: number }>(),
        ops
          .prepare('SELECT path, COUNT(*) AS n FROM error_logs WHERE created_at >= ? GROUP BY path ORDER BY n DESC LIMIT 50')
          .bind(threshold)
          .all<{ path: string; n: number }>(),
        ops
          .prepare('SELECT code, COUNT(*) AS n FROM error_logs WHERE created_at >= ? GROUP BY code')
          .bind(threshold)
          .all<{ code: string; n: number }>(),
      ]);
      totalErrors += Number(total?.n ?? 0);
      paths.results.forEach((row) => add(pathCounts, row.path, Number(row.n)));
      codes.results.forEach((row) => add(codeCounts, row.code, Number(row.n)));
    }

    if (!ops || (await this.hasLegacy())) {
      const snapshot = await this.collection().where('createdAt', '>=', threshold).get();
      for (const item of snapshot.docs.map((d) => d.data() as PlatformErrorLogDoc)) {
        totalErrors += 1;
        add(pathCounts, item.path, 1);
        add(codeCounts, item.code, 1);
      }
    }

    const topPaths = Array.from(pathCounts.entries())
      .map(([path, count]) => ({ path, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    const topCodes = Array.from(codeCounts.entries())
      .map(([code, count]) => ({ code, count }))
      .sort((a, b) => b.count - a.count);

    return {
      hours,
      totalErrors,
      topPaths,
      topCodes,
    };
  }
}
