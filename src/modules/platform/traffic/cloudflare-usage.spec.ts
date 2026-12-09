import {
  cpuVerdict,
  normalizeBuild,
  perMonth,
  PlatformCloudflareUsageService,
  r2ActionClass,
  summarizeBuilds,
} from './cloudflare-usage.service';

describe('cloudflare usage helpers', () => {
  it('explains CPU time in plain words', () => {
    expect(cpuVerdict(1.8)?.label).toBe('Çok hafif');
    expect(cpuVerdict(12)?.label).toBe('Normal');
    expect(cpuVerdict(60)?.label).toBe('Ağır');
    expect(cpuVerdict(400)?.label).toBe('Çok ağır');
    expect(cpuVerdict(null)).toBeNull();
  });

  it('classifies R2 operations for billing', () => {
    expect(r2ActionClass('PutObject')).toBe('A');
    expect(r2ActionClass('ListObjects')).toBe('A');
    expect(r2ActionClass('GetObject')).toBe('B');
    expect(r2ActionClass('HeadObject')).toBe('B');
    expect(r2ActionClass('DeleteObject')).toBe('free');
  });

  it('normalizes REST and event build shapes with durations', () => {
    const rest = normalizeBuild({
      build_uuid: 'b1',
      status: 'stopped',
      build_outcome: 'success',
      created_on: '2026-12-08T08:15:00Z',
      initializing_on: '2026-12-08T08:15:05Z',
      running_on: '2026-12-08T08:15:10Z',
      stopped_on: '2026-12-08T08:17:40Z',
      build_trigger_metadata: { branch: 'main', commit_hash: 'abcdef123', commit_message: 'Fix\nbody', author: 'x' },
    });
    expect(rest).toMatchObject({ id: 'b1', result: 'basarili', durationSec: 150, queueSec: 10, branch: 'main', commit: 'abcdef1', message: 'Fix' });
    const event = normalizeBuild({
      buildUuid: 'b2',
      status: 'failed',
      buildOutcome: 'failure',
      createdAt: '2025-05-01T02:48:57.132Z',
      runningAt: '2025-05-01T02:48:59.132Z',
      stoppedAt: '2025-05-01T02:50:00.132Z',
      buildTriggerMetadata: { branch: 'dev', commitHash: '123' },
    });
    expect(event).toMatchObject({ result: 'basarisiz', durationSec: 61, queueSec: 2, branch: 'dev' });
    expect(normalizeBuild({ status: 'running', running_on: '2026-12-08T08:15:10Z' }).result).toBe('calisiyor');
    expect(summarizeBuilds([rest, event])).toEqual({
      total: 2,
      success: 1,
      failed: 1,
      successRate: 50,
      avgDurationSec: 106,
      maxDurationSec: 150,
    });
  });

  it('scales a window to a month', () => {
    expect(perMonth(100, 86400)).toBe(3000);
  });
});

describe('PlatformCloudflareUsageService', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('requires configuration', async () => {
    delete process.env.CF_ACCOUNT_ID;
    delete process.env.CF_ANALYTICS_TOKEN;
    await expect(new PlatformCloudflareUsageService().details('24h')).rejects.toThrow(/yapılandırılmamış/);
  });

  it('builds sections independently and reports missing permissions per section', async () => {
    process.env.CF_ACCOUNT_ID = 'acc';
    process.env.CF_ANALYTICS_TOKEN = 'tok';
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url);
      if (u.endsWith('/graphql')) {
        const q = JSON.parse(String(init?.body)).query as string;
        if (q.includes('cpuTimeUs'))
          return json({ data: { viewer: { accounts: [{ totals: [{ sum: { cpuTimeUs: 6_000_000, wallTime: 1 }, quantiles: { wallTimeP50: 90_000, wallTimeP99: 900_000 } }] }] } } });
        if (q.includes('byStatus'))
          return json({
            data: {
              viewer: {
                accounts: [
                  {
                    totals: [{ sum: { requests: 1000, errors: 2, subrequests: 4000 }, quantiles: { cpuTimeP50: 4200, cpuTimeP99: 48000 } }],
                    series: [{ sum: { requests: 10 }, quantiles: { cpuTimeP50: 4000, cpuTimeP99: 9000 }, dimensions: { t: '2026-12-09T10:00:00Z' } }],
                    byStatus: [
                      { sum: { requests: 990 }, dimensions: { status: 'success' } },
                      { sum: { requests: 3 }, dimensions: { status: 'exceededResources' } },
                    ],
                  },
                ],
              },
            },
          });
        if (q.includes('scriptName'))
          return json({ data: { viewer: { accounts: [{ rows: [{ sum: { requests: 50, errors: 1, subrequests: 0 }, quantiles: { cpuTimeP50: 1500, cpuTimeP99: 3000 }, dimensions: { scriptName: 'odivon-web' } }] }] } } });
        if (q.includes('d1AnalyticsAdaptiveGroups'))
          return json({
            data: {
              viewer: {
                accounts: [
                  {
                    usage: [{ sum: { readQueries: 10, writeQueries: 5, rowsRead: 200, rowsWritten: 20, queryBatchResponseBytes: 1 }, quantiles: { queryBatchTimeMsP50: 0.4, queryBatchTimeMsP90: 1.2 }, dimensions: { databaseId: 'db1' } }],
                    daily: [{ sum: { readQueries: 10, writeQueries: 5, rowsRead: 200, rowsWritten: 20 }, dimensions: { date: '2026-12-09' } }],
                    storage: [{ max: { databaseSizeBytes: 839680 }, dimensions: { databaseId: 'db1' } }],
                  },
                ],
              },
            },
          });
        // R2: the token lacks access in this test.
        return json({ data: null, errors: [{ message: 'not authorized for that account' }] });
      }
      if (u.includes('/d1/database')) return json({ success: true, result: [{ uuid: 'db1', name: 'odivon-ops-db', num_tables: 6, file_size: 1 }] });
      if (u.includes('/workers/scripts')) return json({ success: true, result: [{ id: 'odivon-main-api', tag: 't1', modified_on: '2026-12-08T08:18:49Z' }, { id: 'odivon-api', tag: 't2', modified_on: '2026-09-23T00:00:00Z' }] });
      if (u.includes('/builds/workers/t1/'))
        return json({ success: true, result: [{ build_uuid: 'b1', status: 'stopped', build_outcome: 'success', created_on: '2026-12-08T08:15:00Z', running_on: '2026-12-08T08:15:10Z', stopped_on: '2026-12-08T08:17:10Z', build_trigger_metadata: { branch: 'main' } }] });
      if (u.includes('/builds/workers/t2/')) return json({ success: false, errors: [{ message: 'not found' }] }, 404);
      if (u.includes('/pages/projects')) return json({ success: true, result: [] });
      return json({ success: false }, 500);
    });

    const out = await new PlatformCloudflareUsageService().details('24h');
    expect(out.cpu.ok).toBe(true);
    if (out.cpu.ok) {
      expect(out.cpu.cpuMs.p50).toBe(4.2);
      expect(out.cpu.avgCpuMs).toBe(6);
      expect(out.cpu.verdictP50?.label).toBe('Çok hafif');
      expect(out.cpu.verdictP99?.label).toBe('Ağır');
      expect(out.cpu.exceededCpuOrMemory).toBe(3);
      expect(out.cpu.monthly.cpuMs).toBe(180_000);
      expect(out.cpu.wallMs).toEqual({ p50: 90, p99: 900 });
    }
    expect(out.workers.ok && out.workers.rows[0].script).toBe('odivon-web');
    expect(out.d1.ok && out.d1.databases[0]).toMatchObject({ name: 'odivon-ops-db', sizeBytes: 839680, rowsRead: 200 });
    expect(out.r2).toMatchObject({ ok: false });
    expect(out.deploys.ok).toBe(true);
    if (out.deploys.ok) {
      expect(out.deploys.buildsAvailable).toBe(true);
      const main = out.deploys.projects.find((p) => p.name === 'odivon-main-api');
      expect(main).toMatchObject({ gitConnected: true, lastBuild: { durationSec: 120, result: 'basarili' } });
      expect(out.deploys.projects.find((p) => p.name === 'odivon-api')?.gitConnected).toBe(false);
    }
  });
});
