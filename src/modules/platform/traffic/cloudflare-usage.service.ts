import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { CF_API_BASE, TRAFFIC_RANGES, TrafficConfig, TrafficRange, trafficConfig } from './traffic.config';

/**
 * Trafik Analizi > Cloudflare ayrıntıları: CPU (sade anlatımla), Worker bazında kullanım, D1, R2 ve
 * projelerin deploy (Workers Builds / Pages) sonuçları.
 *
 * Her bölüm ayrı çağrıdır: token bir izni taşımıyorsa yalnız o bölüm "izin eksik" döner, sayfa
 * çalışmaya devam eder. Gereken izinler (CF_ANALYTICS_TOKEN):
 *  - Account Analytics: Read     → CPU, Worker kullanımı, D1 ve R2 metrikleri (GraphQL)
 *  - Workers Scripts: Read       → proje listesi, son deploy zamanı
 *  - Workers CI: Read            → Workers Builds sonuçları ve süreleri (kullanıcı tokenı gerekir)
 *  - D1: Read                    → veritabanı adları ve boyutu
 *  - Workers R2 Storage: Read    → bucket listesi
 *  - Cloudflare Pages: Read      → Pages projeleri (varsa)
 */

/** Workers Paid plan figures used for the plain-language explanations (Cloudflare docs, 2026-12). */
export const CF_PLAN = {
  cpuLimitMs: 30_000,
  cpuIncludedMsPerMonth: 30_000_000,
  cpuUsdPerMillionMs: 0.02,
  requestsIncludedPerMonth: 10_000_000,
  d1RowsReadIncludedPerMonth: 25_000_000_000,
  d1RowsWrittenIncludedPerMonth: 50_000_000,
  d1StorageIncludedBytes: 5 * 1e9,
  r2StorageFreeBytes: 10 * 1e9,
  r2ClassAFreePerMonth: 1_000_000,
  r2ClassBFreePerMonth: 10_000_000,
} as const;

const QUERY_TIMEOUT_MS = 12_000;
const CACHE_MS = 60_000;
const BUILDS_PER_WORKER = 5;
const MAX_WORKERS_FOR_BUILDS = 40;
const MONTH_SECONDS = 30 * 86400;

export type SectionResult<T> = ({ ok: true } & T) | { ok: false; error: string; permission: string };

class CfError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const round = (v: number, digits = 1) => Math.round(v * 10 ** digits) / 10 ** digits;
const pick = (o: any, ...keys: string[]) => {
  for (const k of keys) if (o?.[k] !== undefined && o?.[k] !== null) return o[k];
  return undefined;
};

// ------------------------------------------------------------------ pure helpers (tested)

export type CpuLevel = 'cok-hafif' | 'normal' | 'agir' | 'cok-agir';

/** Plain-language CPU verdict for a per-request CPU time in ms. */
export function cpuVerdict(ms: number | null): { level: CpuLevel; label: string; text: string } | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  if (ms <= 5)
    return { level: 'cok-hafif', label: 'Çok hafif', text: 'İşlemci neredeyse hiç yorulmuyor. Ortalama bir Cloudflare Worker ~2 ms harcar.' };
  if (ms <= 20)
    return { level: 'normal', label: 'Normal', text: 'Kimlik doğrulama, JSON işleme gibi işler için olağan seviye (10–20 ms).' };
  if (ms <= 100)
    return { level: 'agir', label: 'Ağır', text: 'Bu istekler işlemciyi belirgin kullanıyor; büyük liste/rapor üreten uçlar incelenmeli.' };
  return { level: 'cok-agir', label: 'Çok ağır', text: 'İstek başına çok fazla hesaplama var; limitlere yaklaşmadan optimize edilmeli.' };
}

/** R2 operation class (billing): A = writes/lists, B = reads, free = deletes/aborts. */
export function r2ActionClass(action: string): 'A' | 'B' | 'free' {
  const a = action.toLowerCase();
  if (a.startsWith('delete') || a === 'abortmultipartupload') return 'free';
  if (a.startsWith('get') || a.startsWith('head') || a === 'usagesummary') return 'B';
  return 'A';
}

export interface BuildInfo {
  id: string;
  status: string;
  outcome: string | null;
  /** basarili | basarisiz | iptal | calisiyor | kuyrukta */
  result: 'basarili' | 'basarisiz' | 'iptal' | 'calisiyor' | 'kuyrukta';
  createdAt: string | null;
  finishedAt: string | null;
  /** Build + deploy süresi (çalışmaya başladığı andan bitişe), saniye. */
  durationSec: number | null;
  /** Kuyrukta bekleme (oluşturulma → çalışmaya başlama), saniye. */
  queueSec: number | null;
  branch: string;
  commit: string;
  message: string;
  author: string;
  trigger: string;
}

const ms = (v: unknown): number | null => {
  const t = Date.parse(str(v));
  return Number.isNaN(t) ? null : t;
};

/** Accepts both the REST (snake_case) and event (camelCase) build shapes. */
export function normalizeBuild(raw: any): BuildInfo {
  const meta = pick(raw, 'build_trigger_metadata', 'buildTriggerMetadata') ?? {};
  const status = str(pick(raw, 'status')).toLowerCase();
  const outcome = pick(raw, 'build_outcome', 'buildOutcome');
  const created = ms(pick(raw, 'created_on', 'createdAt', 'created_at'));
  const init = ms(pick(raw, 'initializing_on', 'initializingAt', 'initializing_at'));
  const running = ms(pick(raw, 'running_on', 'runningAt', 'running_at'));
  const stopped = ms(pick(raw, 'stopped_on', 'stoppedAt', 'stopped_at'));
  const start = running ?? init ?? created;
  const o = str(outcome).toLowerCase();
  let result: BuildInfo['result'];
  if (o === 'success' || o === 'succeeded') result = 'basarili';
  else if (o === 'fail' || o === 'failure' || o === 'failed') result = 'basarisiz';
  else if (o === 'cancelled' || o === 'canceled') result = 'iptal';
  else if (status === 'queued' || (!running && !init && !stopped)) result = 'kuyrukta';
  else if (stopped) result = status.includes('fail') ? 'basarisiz' : status.includes('cancel') ? 'iptal' : 'basarili';
  else result = 'calisiyor';
  return {
    id: str(pick(raw, 'build_uuid', 'buildUuid', 'id')),
    status,
    outcome: outcome === undefined || outcome === null ? null : str(outcome),
    result,
    createdAt: created ? new Date(created).toISOString() : null,
    finishedAt: stopped ? new Date(stopped).toISOString() : null,
    durationSec: start && stopped && stopped >= start ? Math.round((stopped - start) / 1000) : null,
    queueSec: created && start && start >= created && start !== created ? Math.round((start - created) / 1000) : null,
    branch: str(pick(meta, 'branch')),
    commit: str(pick(meta, 'commit_hash', 'commitHash')).slice(0, 7),
    message: str(pick(meta, 'commit_message', 'commitMessage')).split('\n')[0].slice(0, 140),
    author: str(pick(meta, 'author')),
    trigger: str(pick(meta, 'build_trigger_source', 'buildTriggerSource')),
  };
}

export function summarizeBuilds(builds: BuildInfo[]) {
  const finished = builds.filter((b) => b.result === 'basarili' || b.result === 'basarisiz');
  const durations = builds.map((b) => b.durationSec).filter((d): d is number => d !== null);
  return {
    total: builds.length,
    success: builds.filter((b) => b.result === 'basarili').length,
    failed: builds.filter((b) => b.result === 'basarisiz').length,
    successRate: finished.length ? Math.round((finished.filter((b) => b.result === 'basarili').length / finished.length) * 100) : null,
    avgDurationSec: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
    maxDurationSec: durations.length ? Math.max(...durations) : null,
  };
}

/** Scales a window total to a 30-day month. */
export function perMonth(value: number, windowSeconds: number): number {
  return windowSeconds > 0 ? (value / windowSeconds) * MONTH_SECONDS : 0;
}

function percent(value: number, of: number) {
  return of > 0 ? round((value / of) * 100, 2) : 0;
}

function seriesDimension(range: TrafficRange): 'datetimeMinute' | 'datetimeFifteenMinutes' | 'datetimeHour' {
  const s = TRAFFIC_RANGES[range].seconds;
  if (s <= 3600) return 'datetimeMinute';
  if (s <= 86400) return 'datetimeFifteenMinutes';
  return 'datetimeHour';
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

// ------------------------------------------------------------------ service

@Injectable()
export class PlatformCloudflareUsageService {
  private readonly logger = new Logger(PlatformCloudflareUsageService.name);
  private readonly cache = new Map<string, { at: number; value: Promise<unknown> }>();

  details(range: TrafficRange) {
    const hit = this.cache.get(range);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as ReturnType<PlatformCloudflareUsageService['build']>;
    const value = this.build(range);
    this.cache.set(range, { at: Date.now(), value });
    value.catch(() => this.cache.delete(range));
    return value;
  }

  private async build(range: TrafficRange) {
    const cfg = trafficConfig();
    if (!cfg.accountId || !cfg.token) {
      throw new AppException(
        ErrorCode.TRAFFIC_ANALYTICS_NOT_CONFIGURED,
        'Trafik analizi yapılandırılmamış: CF_ACCOUNT_ID ve CF_ANALYTICS_TOKEN gerekli.',
      );
    }
    const seconds = TRAFFIC_RANGES[range].seconds;
    const end = new Date();
    const start = new Date(end.getTime() - seconds * 1000);
    const [cpu, workers, d1, r2, deploys] = await Promise.all([
      this.section('Account Analytics: Read', () => this.cpu(cfg, range, start, end)),
      this.section('Account Analytics: Read', () => this.workers(cfg, start, end, seconds)),
      this.section('Account Analytics: Read (+ D1: Read, adlar için)', () => this.d1(cfg, start, end, seconds)),
      this.section('Account Analytics: Read (+ Workers R2 Storage: Read)', () => this.r2(cfg, start, end, seconds)),
      this.section('Workers Scripts: Read + Workers CI: Read', () => this.deploys(cfg)),
    ]);
    return {
      range,
      generatedAt: end.toISOString(),
      windowSeconds: seconds,
      script: cfg.script,
      plan: CF_PLAN,
      cpu,
      workers,
      d1,
      r2,
      deploys,
    };
  }

  private async section<T extends object>(permission: string, run: () => Promise<T>): Promise<SectionResult<T>> {
    try {
      return { ok: true, ...(await run()) };
    } catch (error) {
      const e = error as CfError;
      this.logger.warn(`Cloudflare usage section failed (${permission}): ${e.message}`);
      const denied = e.status === 401 || e.status === 403 || /auth|permission|not entitled|unauthori[sz]ed/i.test(e.message);
      return {
        ok: false,
        error: denied ? `Token bu bölüm için yetkili değil (${e.message.slice(0, 160)})` : e.message.slice(0, 300),
        permission,
      };
    }
  }

  // ---------------------------------------------------------------- CPU (main API Worker)

  private async cpu(cfg: TrafficConfig, range: TrafficRange, start: Date, end: Date) {
    const dim = seriesDimension(range);
    const vars = { account: cfg.accountId, script: cfg.script, start: start.toISOString(), end: end.toISOString() };
    const filter = '{ scriptName: $script, datetime_geq: $start, datetime_leq: $end }';
    const head = 'query ($account: string!, $script: string!, $start: Time!, $end: Time!) { viewer { accounts(filter: { accountTag: $account }) {';
    const [main, extra] = await Promise.all([
      this.graphql(
        cfg,
        `${head}
  totals: workersInvocationsAdaptive(limit: 1, filter: ${filter}) {
    sum { requests errors subrequests }
    quantiles { cpuTimeP25 cpuTimeP50 cpuTimeP75 cpuTimeP90 cpuTimeP99 cpuTimeP999 }
  }
  series: workersInvocationsAdaptive(limit: 2000, filter: ${filter}, orderBy: [${dim}_ASC]) {
    sum { requests }
    quantiles { cpuTimeP50 cpuTimeP99 }
    dimensions { t: ${dim} }
  }
  byStatus: workersInvocationsAdaptive(limit: 20, filter: ${filter}) {
    sum { requests }
    dimensions { status }
  }
} } }`,
        vars,
      ),
      // Total CPU and wall time: separate so a field the schema lacks only drops these numbers.
      this.graphql(
        cfg,
        `${head}
  totals: workersInvocationsAdaptive(limit: 1, filter: ${filter}) {
    sum { cpuTimeUs wallTime }
    quantiles { wallTimeP50 wallTimeP99 }
  }
} } }`,
        vars,
      ).catch((error: Error) => {
        this.logger.warn(`CPU extra fields failed: ${error.message}`);
        return null;
      }),
    ]);
    const t = main?.totals?.[0];
    const q = t?.quantiles ?? {};
    const us = (k: string) => (q[k] === undefined || q[k] === null ? null : round(num(q[k]) / 1000, 2));
    const requests = Math.round(num(t?.sum?.requests));
    const windowSeconds = (end.getTime() - start.getTime()) / 1000;
    const x = extra?.totals?.[0];
    const totalCpuMs = x?.sum?.cpuTimeUs !== undefined && x?.sum?.cpuTimeUs !== null ? num(x.sum.cpuTimeUs) / 1000 : null;
    const avgCpuMs = totalCpuMs !== null && requests > 0 ? round(totalCpuMs / requests, 2) : null;
    // Without the total, the median is a conservative stand-in for the monthly estimate.
    const estCpuMs = totalCpuMs ?? (us('cpuTimeP50') ?? 0) * requests;
    const monthCpuMs = perMonth(estCpuMs, windowSeconds);
    const monthRequests = perMonth(requests, windowSeconds);
    const p50 = us('cpuTimeP50');
    const p99 = us('cpuTimeP99');
    const exceeded = (main?.byStatus ?? [])
      .filter((r: any) => /exceeded/i.test(str(r?.dimensions?.status)))
      .reduce((a: number, r: any) => a + num(r?.sum?.requests), 0);
    return {
      requests,
      errors: Math.round(num(t?.sum?.errors)),
      subrequests: Math.round(num(t?.sum?.subrequests)),
      subrequestsPerRequest: requests > 0 ? round(num(t?.sum?.subrequests) / requests) : 0,
      cpuMs: { p25: us('cpuTimeP25'), p50, p75: us('cpuTimeP75'), p90: us('cpuTimeP90'), p99, p999: us('cpuTimeP999') },
      avgCpuMs,
      totalCpuMs: totalCpuMs === null ? null : Math.round(totalCpuMs),
      wallMs: x?.quantiles
        ? { p50: round(num(x.quantiles.wallTimeP50) / 1000, 1), p99: round(num(x.quantiles.wallTimeP99) / 1000, 1) }
        : null,
      limitMs: CF_PLAN.cpuLimitMs,
      p99OfLimitPct: p99 === null ? null : percent(p99, CF_PLAN.cpuLimitMs),
      exceededCpuOrMemory: Math.round(exceeded),
      verdictP50: cpuVerdict(p50),
      verdictP99: cpuVerdict(p99),
      monthly: {
        requests: Math.round(monthRequests),
        requestsIncluded: CF_PLAN.requestsIncludedPerMonth,
        requestsPct: percent(monthRequests, CF_PLAN.requestsIncludedPerMonth),
        cpuMs: Math.round(monthCpuMs),
        cpuIncludedMs: CF_PLAN.cpuIncludedMsPerMonth,
        cpuPct: percent(monthCpuMs, CF_PLAN.cpuIncludedMsPerMonth),
        cpuExtraUsd: round((Math.max(0, monthCpuMs - CF_PLAN.cpuIncludedMsPerMonth) / 1e6) * CF_PLAN.cpuUsdPerMillionMs, 2),
        estimatedFromMedian: totalCpuMs === null,
      },
      series: (main?.series ?? []).map((r: any) => ({
        t: str(r?.dimensions?.t),
        requests: Math.round(num(r?.sum?.requests)),
        p50: round(num(r?.quantiles?.cpuTimeP50) / 1000, 2),
        p99: round(num(r?.quantiles?.cpuTimeP99) / 1000, 2),
      })),
    };
  }

  // ---------------------------------------------------------------- all Workers in the account

  private async workers(cfg: TrafficConfig, start: Date, end: Date, windowSeconds: number) {
    const data = await this.graphql(
      cfg,
      `query ($account: string!, $start: Time!, $end: Time!) { viewer { accounts(filter: { accountTag: $account }) {
  rows: workersInvocationsAdaptive(limit: 100, filter: { datetime_geq: $start, datetime_leq: $end }, orderBy: [sum_requests_DESC]) {
    sum { requests errors subrequests }
    quantiles { cpuTimeP50 cpuTimeP99 }
    dimensions { scriptName }
  }
} } }`,
      { account: cfg.accountId, start: start.toISOString(), end: end.toISOString() },
    );
    const rows = (data?.rows ?? []).map((r: any) => {
      const requests = Math.round(num(r?.sum?.requests));
      const p50 = round(num(r?.quantiles?.cpuTimeP50) / 1000, 2);
      return {
        script: str(r?.dimensions?.scriptName),
        requests,
        errors: Math.round(num(r?.sum?.errors)),
        errorRate: requests > 0 ? round((num(r?.sum?.errors) / requests) * 100, 2) : 0,
        subrequests: Math.round(num(r?.sum?.subrequests)),
        cpuP50Ms: p50,
        cpuP99Ms: round(num(r?.quantiles?.cpuTimeP99) / 1000, 2),
        // Approximation: median CPU × requests (Cloudflare bills the real total).
        cpuShareMs: Math.round(p50 * requests),
        verdict: cpuVerdict(p50)?.label ?? null,
      };
    });
    const totalRequests = rows.reduce((a: number, r: { requests: number }) => a + r.requests, 0);
    return {
      totalRequests,
      monthlyRequests: Math.round(perMonth(totalRequests, windowSeconds)),
      rows,
    };
  }

  // ---------------------------------------------------------------- D1

  private async d1(cfg: TrafficConfig, start: Date, end: Date, windowSeconds: number) {
    // D1 analytics are per day; storage needs at least a day to have a sample.
    const startDate = isoDate(new Date(Math.min(start.getTime(), end.getTime() - 86400_000)));
    const endDate = isoDate(end);
    const [data, names] = await Promise.all([
      this.graphql(
        cfg,
        `query ($account: string!, $start: Date!, $end: Date!) { viewer { accounts(filter: { accountTag: $account }) {
  usage: d1AnalyticsAdaptiveGroups(limit: 100, filter: { date_geq: $start, date_leq: $end }) {
    sum { readQueries writeQueries rowsRead rowsWritten queryBatchResponseBytes }
    quantiles { queryBatchTimeMsP50 queryBatchTimeMsP90 }
    dimensions { databaseId }
  }
  daily: d1AnalyticsAdaptiveGroups(limit: 1000, filter: { date_geq: $start, date_leq: $end }, orderBy: [date_ASC]) {
    sum { readQueries writeQueries rowsRead rowsWritten }
    dimensions { date }
  }
  storage: d1StorageAdaptiveGroups(limit: 100, filter: { date_geq: $start, date_leq: $end }) {
    max { databaseSizeBytes }
    dimensions { databaseId }
  }
} } }`,
        { account: cfg.accountId, start: startDate, end: endDate },
      ),
      this.rest<any[]>(cfg, `/accounts/${cfg.accountId}/d1/database?per_page=100`).catch(() => null),
    ]);
    const byId = new Map<string, any>();
    for (const db of names ?? []) byId.set(str(db.uuid), db);
    const sizes = new Map<string, number>();
    for (const r of data?.storage ?? []) sizes.set(str(r?.dimensions?.databaseId), num(r?.max?.databaseSizeBytes));
    const ids = new Set<string>([...byId.keys(), ...(data?.usage ?? []).map((r: any) => str(r?.dimensions?.databaseId))]);
    // Analytics are per day: scale to the days actually covered, not the selected window.
    const days = Math.max(1, Math.round((Date.parse(endDate) - Date.parse(startDate)) / 86400_000) + 1);
    const coveredSeconds = Math.max(windowSeconds, days * 86400);
    const databases = [...ids].filter(Boolean).map((id) => {
      const u = (data?.usage ?? []).find((r: any) => str(r?.dimensions?.databaseId) === id);
      const meta = byId.get(id);
      return {
        id,
        name: meta?.name ? str(meta.name) : null,
        tables: meta?.num_tables !== undefined ? num(meta.num_tables) : null,
        sizeBytes: sizes.get(id) ?? (meta?.file_size !== undefined ? num(meta.file_size) : null),
        readQueries: Math.round(num(u?.sum?.readQueries)),
        writeQueries: Math.round(num(u?.sum?.writeQueries)),
        rowsRead: Math.round(num(u?.sum?.rowsRead)),
        rowsWritten: Math.round(num(u?.sum?.rowsWritten)),
        responseBytes: Math.round(num(u?.sum?.queryBatchResponseBytes)),
        queryMsP50: u?.quantiles ? round(num(u.quantiles.queryBatchTimeMsP50), 2) : null,
        queryMsP90: u?.quantiles ? round(num(u.quantiles.queryBatchTimeMsP90), 2) : null,
      };
    });
    const sum = (k: 'rowsRead' | 'rowsWritten' | 'readQueries' | 'writeQueries') => databases.reduce((a, d) => a + d[k], 0);
    const sizeBytes = databases.reduce((a, d) => a + (d.sizeBytes ?? 0), 0);
    const monthRead = perMonth(sum('rowsRead'), coveredSeconds);
    const monthWritten = perMonth(sum('rowsWritten'), coveredSeconds);
    const dailyMap = new Map<string, { date: string; readQueries: number; writeQueries: number; rowsRead: number; rowsWritten: number }>();
    for (const r of data?.daily ?? []) {
      const date = str(r?.dimensions?.date);
      const cur = dailyMap.get(date) ?? { date, readQueries: 0, writeQueries: 0, rowsRead: 0, rowsWritten: 0 };
      cur.readQueries += Math.round(num(r?.sum?.readQueries));
      cur.writeQueries += Math.round(num(r?.sum?.writeQueries));
      cur.rowsRead += Math.round(num(r?.sum?.rowsRead));
      cur.rowsWritten += Math.round(num(r?.sum?.rowsWritten));
      dailyMap.set(date, cur);
    }
    return {
      fromDate: startDate,
      toDate: endDate,
      namesAvailable: names !== null,
      totals: {
        readQueries: sum('readQueries'),
        writeQueries: sum('writeQueries'),
        rowsRead: sum('rowsRead'),
        rowsWritten: sum('rowsWritten'),
        sizeBytes,
      },
      monthly: {
        rowsRead: Math.round(monthRead),
        rowsReadIncluded: CF_PLAN.d1RowsReadIncludedPerMonth,
        rowsReadPct: percent(monthRead, CF_PLAN.d1RowsReadIncludedPerMonth),
        rowsWritten: Math.round(monthWritten),
        rowsWrittenIncluded: CF_PLAN.d1RowsWrittenIncludedPerMonth,
        rowsWrittenPct: percent(monthWritten, CF_PLAN.d1RowsWrittenIncludedPerMonth),
        storageIncludedBytes: CF_PLAN.d1StorageIncludedBytes,
        storagePct: percent(sizeBytes, CF_PLAN.d1StorageIncludedBytes),
      },
      databases,
      daily: [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    };
  }

  // ---------------------------------------------------------------- R2

  private async r2(cfg: TrafficConfig, start: Date, end: Date, windowSeconds: number) {
    // Storage is sampled periodically, so look back at least two days for the latest value.
    const storageStart = new Date(Math.min(start.getTime(), end.getTime() - 2 * 86400_000));
    const [data, buckets] = await Promise.all([
      this.graphql(
        cfg,
        `query ($account: string!, $start: Time!, $end: Time!, $storageStart: Time!) { viewer { accounts(filter: { accountTag: $account }) {
  ops: r2OperationsAdaptiveGroups(limit: 500, filter: { datetime_geq: $start, datetime_leq: $end }) {
    sum { requests }
    dimensions { bucketName actionType }
  }
  storage: r2StorageAdaptiveGroups(limit: 100, filter: { datetime_geq: $storageStart, datetime_leq: $end }) {
    max { objectCount payloadSize metadataSize uploadCount }
    dimensions { bucketName }
  }
} } }`,
        { account: cfg.accountId, start: start.toISOString(), end: end.toISOString(), storageStart: storageStart.toISOString() },
      ),
      this.rest<any>(cfg, `/accounts/${cfg.accountId}/r2/buckets?per_page=100`).catch(() => null),
    ]);
    const list: any[] = Array.isArray(buckets) ? buckets : Array.isArray(buckets?.buckets) ? buckets.buckets : [];
    type Bucket = {
      name: string;
      createdAt: string | null;
      location: string | null;
      objects: number | null;
      sizeBytes: number | null;
      classA: number;
      classB: number;
      free: number;
      operations: Array<{ action: string; class: 'A' | 'B' | 'free'; requests: number }>;
    };
    const map = new Map<string, Bucket>();
    const get = (name: string) => {
      let b = map.get(name);
      if (!b) {
        b = { name, createdAt: null, location: null, objects: null, sizeBytes: null, classA: 0, classB: 0, free: 0, operations: [] };
        map.set(name, b);
      }
      return b;
    };
    for (const b of list) {
      const x = get(str(b.name));
      x.createdAt = b.creation_date ? str(b.creation_date) : null;
      x.location = b.location ? str(b.location) : null;
    }
    for (const r of data?.storage ?? []) {
      const x = get(str(r?.dimensions?.bucketName));
      x.objects = Math.round(num(r?.max?.objectCount));
      x.sizeBytes = Math.round(num(r?.max?.payloadSize) + num(r?.max?.metadataSize));
    }
    for (const r of data?.ops ?? []) {
      const x = get(str(r?.dimensions?.bucketName));
      const action = str(r?.dimensions?.actionType);
      const cls = r2ActionClass(action);
      const requests = Math.round(num(r?.sum?.requests));
      if (cls === 'A') x.classA += requests;
      else if (cls === 'B') x.classB += requests;
      else x.free += requests;
      x.operations.push({ action, class: cls, requests });
    }
    const all = [...map.values()].filter((b) => b.name);
    for (const b of all) b.operations.sort((a, c) => c.requests - a.requests);
    const classA = all.reduce((a, b) => a + b.classA, 0);
    const classB = all.reduce((a, b) => a + b.classB, 0);
    const sizeBytes = all.reduce((a, b) => a + (b.sizeBytes ?? 0), 0);
    const monthA = perMonth(classA, windowSeconds);
    const monthB = perMonth(classB, windowSeconds);
    return {
      listAvailable: buckets !== null,
      totals: { classA, classB, objects: all.reduce((a, b) => a + (b.objects ?? 0), 0), sizeBytes },
      monthly: {
        classA: Math.round(monthA),
        classAFree: CF_PLAN.r2ClassAFreePerMonth,
        classAPct: percent(monthA, CF_PLAN.r2ClassAFreePerMonth),
        classB: Math.round(monthB),
        classBFree: CF_PLAN.r2ClassBFreePerMonth,
        classBPct: percent(monthB, CF_PLAN.r2ClassBFreePerMonth),
        storageFreeBytes: CF_PLAN.r2StorageFreeBytes,
        storagePct: percent(sizeBytes, CF_PLAN.r2StorageFreeBytes),
      },
      buckets: all,
    };
  }

  // ---------------------------------------------------------------- deploys (Workers Builds + Pages)

  private async deploys(cfg: TrafficConfig) {
    const scripts = await this.rest<any[]>(cfg, `/accounts/${cfg.accountId}/workers/scripts`);
    const workers = (scripts ?? [])
      .map((s) => ({
        name: str(s.id),
        tag: str(s.tag),
        createdAt: s.created_on ? str(s.created_on) : null,
        modifiedAt: s.modified_on ? str(s.modified_on) : null,
      }))
      .sort((a, b) => str(b.modifiedAt).localeCompare(str(a.modifiedAt)));

    let buildsError: string | null = null;
    const builds = await Promise.all(
      workers.slice(0, MAX_WORKERS_FOR_BUILDS).map(async (w) => {
        if (!w.tag) return { name: w.name, connected: false, builds: [] as BuildInfo[] };
        try {
          const list = await this.rest<any[]>(
            cfg,
            `/accounts/${cfg.accountId}/builds/workers/${encodeURIComponent(w.tag)}/builds?per_page=${BUILDS_PER_WORKER}&page=1`,
          );
          return { name: w.name, connected: true, builds: (list ?? []).map(normalizeBuild) };
        } catch (error) {
          const e = error as CfError;
          // 404 = this Worker has no Git connection (deployed with wrangler).
          if (e.status !== 404 && !buildsError) buildsError = e.message.slice(0, 200);
          return { name: w.name, connected: false, builds: [] as BuildInfo[] };
        }
      }),
    );
    const byName = new Map(builds.map((b) => [b.name, b]));

    const projects = workers.map((w) => {
      const b = byName.get(w.name);
      const list = b?.builds ?? [];
      const last = list[0] ?? null;
      return {
        name: w.name,
        kind: 'worker' as const,
        createdAt: w.createdAt,
        lastDeployAt: last?.finishedAt ?? w.modifiedAt,
        gitConnected: Boolean(b?.connected && list.length),
        lastBuild: last,
        builds: list,
        summary: summarizeBuilds(list),
      };
    });

    const pages = await this.rest<any[]>(cfg, `/accounts/${cfg.accountId}/pages/projects?per_page=50`)
      .then((list) =>
        (list ?? []).map((p) => {
          const d = p.latest_deployment ?? null;
          const stages: any[] = Array.isArray(d?.stages) ? d.stages : [];
          const first = ms(stages[0]?.started_on ?? d?.created_on);
          const lastStage = stages.length ? stages[stages.length - 1] : d?.latest_stage;
          const endAt = ms(lastStage?.ended_on);
          const status = str(d?.latest_stage?.status).toLowerCase();
          const build: BuildInfo | null = d
            ? {
                id: str(d.id),
                status,
                outcome: null,
                result:
                  status === 'success' ? 'basarili' : status === 'failure' ? 'basarisiz' : status === 'canceled' ? 'iptal' : status === 'idle' ? 'kuyrukta' : 'calisiyor',
                createdAt: d.created_on ? str(d.created_on) : null,
                finishedAt: endAt ? new Date(endAt).toISOString() : null,
                durationSec: first && endAt && endAt >= first ? Math.round((endAt - first) / 1000) : null,
                queueSec: null,
                branch: str(d?.deployment_trigger?.metadata?.branch),
                commit: str(d?.deployment_trigger?.metadata?.commit_hash).slice(0, 7),
                message: str(d?.deployment_trigger?.metadata?.commit_message).split('\n')[0].slice(0, 140),
                author: '',
                trigger: str(d?.deployment_trigger?.type),
              }
            : null;
          return {
            name: str(p.name),
            kind: 'pages' as const,
            createdAt: p.created_on ? str(p.created_on) : null,
            lastDeployAt: build?.finishedAt ?? build?.createdAt ?? null,
            gitConnected: Boolean(p.source),
            lastBuild: build,
            builds: build ? [build] : [],
            summary: summarizeBuilds(build ? [build] : []),
          };
        }),
      )
      .catch(() => [] as never[]);

    const all = [...projects, ...pages];
    const recent = all
      .flatMap((p) => p.builds.map((b) => ({ project: p.name, kind: p.kind, ...b })))
      .sort((a, b) => str(b.createdAt).localeCompare(str(a.createdAt)))
      .slice(0, 30);
    return {
      buildsAvailable: buildsError === null,
      buildsError: buildsError
        ? `Workers Builds okunamadı: ${buildsError}. Token'a "Workers CI: Read" izni ekleyin (Builds API kullanıcı tokenı ister).`
        : null,
      totals: {
        projects: all.length,
        connected: all.filter((p) => p.gitConnected).length,
        ...summarizeBuilds(recent),
      },
      projects: all,
      recent,
    };
  }

  // ---------------------------------------------------------------- HTTP helpers

  private async request(cfg: TrafficConfig, path: string, init: RequestInit = {}): Promise<any> {
    let res: Response;
    try {
      res = await fetch(`${CF_API_BASE}${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(QUERY_TIMEOUT_MS),
      });
    } catch (error) {
      throw new CfError(`Cloudflare API'ye ulaşılamadı: ${(error as Error).message}`, 0);
    }
    const text = await res.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* non-JSON error page */
    }
    if (!res.ok) {
      const msg = body?.errors?.map((e: any) => e?.message).filter(Boolean).join('; ') || text.slice(0, 200);
      throw new CfError(`Cloudflare API ${res.status}: ${msg}`, res.status);
    }
    return body;
  }

  private async rest<T>(cfg: TrafficConfig, path: string): Promise<T> {
    const body = await this.request(cfg, path);
    if (body && body.success === false) {
      throw new CfError(body.errors?.map((e: any) => e?.message).join('; ') || 'Cloudflare API hatası', 400);
    }
    return body?.result as T;
  }

  private async graphql(cfg: TrafficConfig, query: string, variables: Record<string, unknown>): Promise<any> {
    const body = await this.request(cfg, '/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    if (body?.errors?.length) {
      const msg = body.errors.map((e: any) => e?.message).join('; ').slice(0, 300);
      throw new CfError(`Cloudflare GraphQL: ${msg}`, /not authorized|authz|permission/i.test(msg) ? 403 : 400);
    }
    return body?.data?.viewer?.accounts?.[0] ?? null;
  }
}
