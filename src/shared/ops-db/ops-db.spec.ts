import { ArgumentsHost, Logger } from '@nestjs/common';
import { ErrorLogService } from '../errors/error-log.service';
import { GlobalExceptionFilter } from '../errors/global-exception.filter';
import { FakeFirestore } from '../testing/fake-firestore';
import { PlatformErrorLogsService } from '../../modules/platform/logs/error-logs.service';
import { ClientVersionTracker } from '../../modules/platform/releases/client-version-tracker.service';
import { PlatformReleasesService } from '../../modules/platform/releases/releases.service';
import { opsDatabase, opsId, setOpsDatabase } from './ops-db';
import { SqliteOpsDatabase } from './sqlite-ops-db';

let ops: SqliteOpsDatabase;
beforeEach(() => {
  ops = new SqliteOpsDatabase();
  setOpsDatabase(ops);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  ops.close();
  jest.restoreAllMocks();
});

const rows = (sql: string) => ops.db.prepare(sql).all() as Record<string, unknown>[];
const error = (over: Record<string, unknown> = {}) => ({ method: 'GET', path: '/api/v1/x?y=1', status: 500, code: 'INTERNAL_ERROR', message: 'boom', ...over });

describe('SqliteOpsDatabase', () => {
  it('applies the D1 migrations and rolls a failed batch back', async () => {
    expect(rows("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((r) => r['name'])).toEqual(
      expect.arrayContaining(['client_version_events', 'client_versions', 'error_logs']),
    );
    const insert = (id: string) =>
      ops.prepare("INSERT INTO client_version_events (tenant_id, id, module, to_version, at) VALUES ('t', ?, 'gym', '1', 'x')").bind(id);
    await expect(ops.batch([insert('a'), insert('a')])).rejects.toThrow();
    expect(rows('SELECT * FROM client_version_events')).toEqual([]);
  });

  it('makes ids that sort by creation time', () => {
    expect(opsId(1_000) < opsId(2_000)).toBe(true);
    expect(opsId(1_000)).not.toBe(opsId(1_000));
  });
});

describe('error logs in D1', () => {
  it('records to D1 (not Firestore), lists with SQL filters and paging, purges by age', async () => {
    const db = new FakeFirestore();
    const log = new ErrorLogService({ db } as never);
    await log.record(error({ path: '/api/v1/gym/members?q=1', message: 'members down' }));
    await log.record(error({ path: '/api/v1/vet/patients', status: 503, code: 'FIRESTORE_QUOTA_EXCEEDED', message: 'quota' }));
    await log.record(error({ path: '/api/v1/gym/members?q=1', message: 'members down' })); // throttled
    expect(db.docs.size).toBe(0);
    expect(rows('SELECT path, status FROM error_logs ORDER BY path')).toEqual([
      { path: '/api/v1/gym/members', status: 500 },
      { path: '/api/v1/vet/patients', status: 503 },
    ]);

    const service = new PlatformErrorLogsService({ db } as never);
    expect(await service.list({ status: '503' })).toMatchObject({ total: 1, items: [{ code: 'FIRESTORE_QUOTA_EXCEEDED', path: '/api/v1/vet/patients' }] });
    expect(await service.list({ q: 'MEMBERS', pageSize: '1' })).toMatchObject({ total: 1, totalPages: 1, items: [{ message: 'members down' }] });
    expect((await service.list({ pageSize: '1', page: '2' })).items).toHaveLength(1);
    expect(await service.getSummary(24)).toMatchObject({ totalErrors: 2, topCodes: expect.arrayContaining([{ code: 'FIRESTORE_QUOTA_EXCEEDED', count: 1 }]) });

    ops.db.prepare("UPDATE error_logs SET created_at = '2020-01-01T00:00:00.000Z' WHERE status = 503").run();
    expect(await log.purgeOlderThan(30)).toBe(1);
    expect(rows('SELECT status FROM error_logs')).toEqual([{ status: 500 }]);
  });

  it('merges entries Firestore still holds from before the move', async () => {
    const db = new FakeFirestore();
    db.docs.set('platformErrorLogs/old', { id: 'old', createdAt: new Date(Date.now() - 3_600_000).toISOString(), ...error({ path: '/old', message: 'legacy' }) });
    await new ErrorLogService({ db } as never).record(error({ path: '/new', message: 'fresh' }));
    const service = new PlatformErrorLogsService({ db } as never);
    const listed = await service.list({});
    expect(listed.total).toBe(2);
    expect(listed.items.map((item) => item.path)).toEqual(['/new', '/old']);
    expect((await service.getSummary(24)).totalErrors).toBe(2);
  });

  it('falls back to Firestore when D1 rejects the write', async () => {
    const db = new FakeFirestore();
    ops.db.exec('DROP TABLE error_logs');
    await new ErrorLogService({ db } as never).record(error({ path: '/fallback' }));
    expect([...db.docs.values()]).toEqual([expect.objectContaining({ path: '/fallback' })]);
  });

  it('records an exhausted Firestore quota once D1 holds the log', () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const json = jest.fn();
    const response = { status: jest.fn().mockReturnValue({ json }) };
    const request = { method: 'GET', originalUrl: '/api/v1/gym/members', header: () => undefined };
    const args = { switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }) } as unknown as ArgumentsHost;
    new GlobalExceptionFilter({ record } as never).catch(Object.assign(new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.'), { code: 8 }), args);
    expect(response.status).toHaveBeenCalledWith(503);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ status: 503, code: 'FIRESTORE_QUOTA_EXCEEDED' }));
    setOpsDatabase(null);
    expect(opsDatabase()).toBeNull();
  });
});

describe('client versions in D1', () => {
  it('starts from the version on the tenant document, records changes as D1 events, and readers overlay them', async () => {
    const db = new FakeFirestore();
    const legacy = { version: '1.0.0', firstSeenAt: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-02T00:00:00.000Z', lastSeenBy: 'u0' };
    db.docs.set('tenants/t1', { id: 't1', modules: ['gym'], clientVersions: { gym: legacy } });
    const tenantBefore = JSON.stringify(db.docs.get('tenants/t1'));

    await new ClientVersionTracker({ db } as never).record({ tenantId: 't1', module: 'gym', version: '1.0.0', userId: 'u1' });
    expect(rows('SELECT version, first_seen_at, last_seen_by FROM client_versions')).toEqual([
      { version: '1.0.0', first_seen_at: legacy.firstSeenAt, last_seen_by: 'u1' },
    ]);
    expect(rows('SELECT * FROM client_version_events')).toEqual([]);

    await new ClientVersionTracker({ db } as never).record({ tenantId: 't1', module: 'gym', version: '1.1.0', userId: 'u2' });
    expect(rows('SELECT from_version, to_version, user_id FROM client_version_events')).toEqual([
      { from_version: '1.0.0', to_version: '1.1.0', user_id: 'u2' },
    ]);
    expect(JSON.stringify(db.docs.get('tenants/t1'))).toBe(tenantBefore); // no Firestore write

    const releases = new PlatformReleasesService({ db } as never, {} as never);
    const versions = await releases.tenantVersions('t1');
    expect(versions.modules).toEqual([expect.objectContaining({ module: 'gym', current: expect.objectContaining({ version: '1.1.0' }) })]);
    expect(versions.history.map((event) => event.toVersion)).toEqual(['1.1.0']);
    const overview = await releases.overview();
    expect(overview.modules.find((m) => m.module === 'gym')).toMatchObject({ reportedCount: 1, versions: [{ version: '1.1.0', count: 1 }] });
  });
});
