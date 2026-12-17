import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { opsDatabase, OpsDatabase, OpsValue } from '../../../shared/ops-db/ops-db';
import {
  graphVersion,
  metaAppSecret,
  platformAccessToken,
  webhookConfigured,
  webhookVerifyToken,
} from './whatsapp.config';
import { WhatsappGraphClient, WhatsappGraphError } from './whatsapp-graph.client';
import { WhatsappMessagingService } from './whatsapp-messaging.service';
import { WhatsappRepository } from './whatsapp.repository';

/**
 * Read-only view of the WhatsApp Cloud API layer for the management panel (/whatsapp): settings,
 * connected accounts and numbers, delivery statistics, failures and templates. Everything comes
 * from the D1 tables of migrations/ops/0007_whatsapp.sql; Firestore is not read. Tokens and PINs
 * never leave the server.
 */

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v) || 0);

export const WA_TABLES = ['wa_accounts', 'wa_numbers', 'wa_templates', 'wa_messages', 'wa_contacts', 'wa_webhook_events'];

/** Statuses that count as delivered to the phone (read and played imply delivered). */
const DELIVERED = ['delivered', 'read', 'played'];
const FAILED = ['failed', 'error'];

export interface MonitorMessagesQuery {
  status?: string;
  product?: string;
  tenantId?: string;
  phoneNumberId?: string;
  kind?: string;
  errorCode?: number;
  q?: string;
  hours?: number;
  /** created_at of the last row of the previous page. */
  before?: string;
  limit?: number;
}

function clampHours(hours: unknown, fallback = 24): number {
  const value = Number(hours);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(Math.round(value), 24 * 90);
}

/** Hourly buckets up to 3 days, daily after that. */
function bucketFor(hours: number): { size: 'hour' | 'day'; length: number } {
  return hours <= 72 ? { size: 'hour', length: 13 } : { size: 'day', length: 10 };
}

@Injectable()
export class WhatsappMonitorService {
  constructor(
    private readonly repo: WhatsappRepository,
    private readonly graph: WhatsappGraphClient,
    private readonly messaging: WhatsappMessagingService,
  ) {}

  /** Which secrets and tables exist; the page shows a setup checklist from this. */
  async health() {
    const ops = opsDatabase();
    let missingTables = WA_TABLES;
    if (ops) {
      const { results } = await ops
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'wa\\_%' ESCAPE '\\'`)
        .all<Row>();
      const present = new Set(results.map((r) => String(r['name'])));
      missingTables = WA_TABLES.filter((t) => !present.has(t));
    }
    const config = {
      metaAppId: Boolean(process.env.META_APP_ID),
      metaAppSecret: Boolean(metaAppSecret()),
      verifyToken: Boolean(webhookVerifyToken()),
      platformToken: Boolean(platformAccessToken()),
      tokensEncKey: Boolean(process.env.WHATSAPP_TOKENS_ENC_KEY),
      webhookConfigured: webhookConfigured(),
      graphVersion: graphVersion(),
    };
    return {
      database: Boolean(ops),
      missingTables,
      ready: Boolean(ops) && missingTables.length === 0,
      config,
      webhookPath: '/api/v1/whatsapp/webhook',
    };
  }

  async overview(hoursInput?: unknown, now = new Date()) {
    const hours = clampHours(hoursInput);
    const health = await this.health();
    if (!health.ready) return { ready: false as const, hours, health };
    const ops = opsDatabase() as OpsDatabase;
    const since = new Date(now.getTime() - hours * 3_600_000).toISOString();
    const day = new Date(now.getTime() - 24 * 3_600_000).toISOString();

    const [accounts, numbers, contacts, statusRows, productRows, tenantRows, errorRows, kindRows, templates, lastEvent, events, pricing] =
      await Promise.all([
        ops.prepare('SELECT kind, status, COUNT(*) AS n FROM wa_accounts GROUP BY kind, status').all<Row>(),
        ops.prepare('SELECT quality_rating AS q, status, COUNT(*) AS n FROM wa_numbers GROUP BY quality_rating, status').all<Row>(),
        ops
          .prepare(
            `SELECT COUNT(*) AS total, SUM(CASE WHEN marketing_opt_out = 1 THEN 1 ELSE 0 END) AS optOut,
               SUM(CASE WHEN last_inbound_at >= ? THEN 1 ELSE 0 END) AS openWindows,
               SUM(CASE WHEN last_inbound_at >= ? THEN 1 ELSE 0 END) AS inboundInRange
             FROM wa_contacts`,
          )
          .bind(day, since)
          .first<Row>(),
        ops.prepare('SELECT status, COUNT(*) AS n FROM wa_messages WHERE created_at >= ? GROUP BY status').bind(since).all<Row>(),
        this.groupBy(ops, 'product', since),
        this.groupBy(ops, 'tenant_id', since, 10),
        ops
          .prepare(
            `SELECT error_code AS code, MAX(error_detail) AS detail, COUNT(*) AS n, MAX(created_at) AS lastAt
             FROM wa_messages WHERE created_at >= ? AND status IN ('failed', 'error')
             GROUP BY error_code ORDER BY n DESC LIMIT 10`,
          )
          .bind(since)
          .all<Row>(),
        ops.prepare('SELECT kind, COUNT(*) AS n FROM wa_messages WHERE created_at >= ? GROUP BY kind').bind(since).all<Row>(),
        ops.prepare('SELECT status, COUNT(*) AS n FROM wa_templates GROUP BY status').all<Row>(),
        ops.prepare('SELECT MAX(received_at) AS at FROM wa_webhook_events').first<Row>(),
        ops.prepare('SELECT COUNT(*) AS n FROM wa_webhook_events WHERE received_at >= ?').bind(since).first<Row>(),
        ops
          .prepare(
            `SELECT pricing_category AS category, COUNT(*) AS n FROM wa_messages
             WHERE created_at >= ? AND billable = 1 GROUP BY pricing_category`,
          )
          .bind(since)
          .all<Row>(),
      ]);

    const byStatus: Record<string, number> = {};
    for (const r of statusRows.results) byStatus[String(r['status'])] = num(r['n']);
    const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
    const delivered = DELIVERED.reduce((a, s) => a + (byStatus[s] ?? 0), 0);
    const read = (byStatus['read'] ?? 0) + (byStatus['played'] ?? 0);
    const failed = FAILED.reduce((a, s) => a + (byStatus[s] ?? 0), 0);
    const pending = (byStatus['accepted'] ?? 0) + (byStatus['sent'] ?? 0);
    const rate = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

    const accountCounts = { total: 0, platform: 0, customer: 0, active: 0, disconnected: 0, other: 0 };
    for (const r of accounts.results) {
      const n = num(r['n']);
      accountCounts.total += n;
      if (r['kind'] === 'platform') accountCounts.platform += n;
      else accountCounts.customer += n;
      if (r['status'] === 'active') accountCounts.active += n;
      else if (r['status'] === 'disconnected') accountCounts.disconnected += n;
      else accountCounts.other += n;
    }
    const numberCounts = { total: 0, green: 0, yellow: 0, red: 0, unknown: 0, connected: 0 };
    for (const r of numbers.results) {
      const n = num(r['n']);
      numberCounts.total += n;
      const q = String(r['q'] ?? '').toUpperCase();
      if (q === 'GREEN' || q === 'HIGH') numberCounts.green += n;
      else if (q === 'YELLOW' || q === 'MEDIUM') numberCounts.yellow += n;
      else if (q === 'RED' || q === 'LOW') numberCounts.red += n;
      else numberCounts.unknown += n;
      if (String(r['status'] ?? '').toUpperCase() === 'CONNECTED') numberCounts.connected += n;
    }
    const templateCounts: Record<string, number> = {};
    for (const r of templates.results) templateCounts[String(r['status'] ?? 'UNKNOWN')] = num(r['n']);

    return {
      ready: true as const,
      hours,
      since,
      health,
      accounts: accountCounts,
      numbers: numberCounts,
      contacts: {
        total: num(contacts?.['total']),
        marketingOptOut: num(contacts?.['optOut']),
        openWindows: num(contacts?.['openWindows']),
        inboundInRange: num(contacts?.['inboundInRange']),
      },
      messages: {
        total,
        delivered,
        read,
        failed,
        pending,
        deliveryRate: rate(delivered, total - pending),
        readRate: rate(read, delivered),
        failureRate: rate(failed, total),
        byStatus,
        byKind: kindRows.results.map((r) => ({ kind: String(r['kind']), count: num(r['n']) })),
        byProduct: productRows,
        topTenants: tenantRows,
        billable: pricing.results.map((r) => ({ category: str(r['category']) ?? 'unknown', count: num(r['n']) })),
      },
      errors: errorRows.results.map((r) => ({
        code: r['code'] === null || r['code'] === undefined ? null : num(r['code']),
        detail: str(r['detail']),
        count: num(r['n']),
        lastAt: str(r['lastAt']),
      })),
      templates: templateCounts,
      webhook: { lastEventAt: str(lastEvent?.['at']), eventsInRange: num(events?.['n']) },
      series: await this.series(ops, hours, now),
    };
  }

  private async groupBy(ops: OpsDatabase, column: 'product' | 'tenant_id', since: string, limit = 20) {
    const { results } = await ops
      .prepare(
        `SELECT ${column} AS k, COUNT(*) AS total,
           SUM(CASE WHEN status IN ('delivered', 'read', 'played') THEN 1 ELSE 0 END) AS delivered,
           SUM(CASE WHEN status IN ('failed', 'error') THEN 1 ELSE 0 END) AS failed
         FROM wa_messages WHERE created_at >= ? GROUP BY ${column} ORDER BY total DESC LIMIT ${limit}`,
      )
      .bind(since)
      .all<Row>();
    return results.map((r) => ({
      key: str(r['k']),
      total: num(r['total']),
      delivered: num(r['delivered']),
      failed: num(r['failed']),
    }));
  }

  /** Sent / delivered / failed per hour (or day), oldest first, with empty buckets filled in. */
  private async series(ops: OpsDatabase, hours: number, now: Date) {
    const { size, length } = bucketFor(hours);
    const unit = size === 'hour' ? 3_600_000 : 86_400_000;
    const buckets = size === 'hour' ? hours : Math.ceil(hours / 24);
    const end = Math.floor(now.getTime() / unit) * unit + unit;
    const start = end - buckets * unit;
    const { results } = await ops
      .prepare(
        `SELECT substr(created_at, 1, ${length}) AS b, COUNT(*) AS total,
           SUM(CASE WHEN status IN ('delivered', 'read', 'played') THEN 1 ELSE 0 END) AS delivered,
           SUM(CASE WHEN status IN ('failed', 'error') THEN 1 ELSE 0 END) AS failed
         FROM wa_messages WHERE created_at >= ? GROUP BY b`,
      )
      .bind(new Date(start).toISOString())
      .all<Row>();
    const found = new Map(results.map((r) => [String(r['b']), r]));
    const points: { at: string; total: number; delivered: number; failed: number }[] = [];
    for (let t = start; t < end; t += unit) {
      const at = new Date(t).toISOString();
      const r = found.get(at.slice(0, length));
      points.push({ at, total: num(r?.['total']), delivered: num(r?.['delivered']), failed: num(r?.['failed']) });
    }
    return { size, points };
  }

  /** Accounts with their numbers; secrets are reduced to "present / expires". */
  async accounts() {
    const ops = await this.readyOps();
    const [accounts, numbers, stats] = await Promise.all([
      ops.prepare('SELECT * FROM wa_accounts ORDER BY connected_at DESC').all<Row>(),
      ops.prepare('SELECT * FROM wa_numbers ORDER BY created_at DESC').all<Row>(),
      ops
        .prepare(
          `SELECT phone_number_id AS id, COUNT(*) AS total,
             SUM(CASE WHEN status IN ('failed', 'error') THEN 1 ELSE 0 END) AS failed, MAX(created_at) AS lastAt
           FROM wa_messages WHERE created_at >= ? GROUP BY phone_number_id`,
        )
        .bind(new Date(Date.now() - 24 * 3_600_000).toISOString())
        .all<Row>(),
    ]);
    const statsOf = new Map(stats.results.map((r) => [String(r['id']), r]));
    const toNumber = (r: Row) => {
      const s = statsOf.get(String(r['phone_number_id']));
      let products: string[] = [];
      try {
        const parsed = JSON.parse(String(r['products'] ?? '[]')) as unknown;
        if (Array.isArray(parsed)) products = parsed.map(String);
      } catch {
        products = [];
      }
      return {
        phoneNumberId: String(r['phone_number_id']),
        wabaId: str(r['waba_id']),
        tenantId: String(r['tenant_id']),
        branchId: str(r['branch_id']),
        inboundProduct: str(r['inbound_product']),
        products,
        displayPhone: str(r['display_phone']),
        verifiedName: str(r['verified_name']),
        nameStatus: str(r['name_status']),
        qualityRating: str(r['quality_rating']),
        messagingLimit: str(r['messaging_limit']),
        status: str(r['status']),
        hasPin: Boolean(r['pin_enc']),
        createdAt: String(r['created_at']),
        updatedAt: String(r['updated_at']),
        sent24h: num(s?.['total']),
        failed24h: num(s?.['failed']),
        lastMessageAt: str(s?.['lastAt']),
      };
    };
    const allNumbers = numbers.results.map(toNumber);
    const list = accounts.results.map((r) => {
      const wabaId = String(r['waba_id']);
      return {
        wabaId,
        tenantId: String(r['tenant_id']),
        kind: r['kind'] === 'platform' ? 'platform' : 'customer',
        businessId: str(r['business_id']),
        name: str(r['name']),
        hasToken: Boolean(r['token_enc']),
        tokenExpiresAt: str(r['token_expires_at']),
        hasPaymentMethod:
          r['has_payment_method'] === null || r['has_payment_method'] === undefined ? null : num(r['has_payment_method']) === 1,
        onboarding: str(r['onboarding']),
        status: String(r['status'] ?? 'active'),
        statusDetail: str(r['status_detail']),
        connectedAt: String(r['connected_at']),
        updatedAt: String(r['updated_at']),
        numbers: allNumbers.filter((n) => n.wabaId === wabaId),
      };
    });
    const known = new Set(list.map((a) => a.wabaId));
    return {
      accounts: list,
      /** Numbers linked by id only (no account row), sent with the platform token. */
      looseNumbers: allNumbers.filter((n) => !n.wabaId || !known.has(n.wabaId)),
    };
  }

  async messages(query: MonitorMessagesQuery) {
    const ops = await this.readyOps();
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 200);
    const where: string[] = [];
    const values: OpsValue[] = [];
    const add = (sql: string, ...v: OpsValue[]) => {
      where.push(sql);
      values.push(...v);
    };
    if (query.status === 'failed') add(`status IN ('failed', 'error')`);
    else if (query.status === 'delivered') add(`status IN ('delivered', 'read', 'played')`);
    else if (query.status === 'pending') add(`status IN ('accepted', 'sent')`);
    else if (query.status) add('status = ?', query.status);
    if (query.product) add('product = ?', query.product);
    if (query.tenantId) add('tenant_id = ?', query.tenantId);
    if (query.phoneNumberId) add('phone_number_id = ?', query.phoneNumberId);
    if (query.kind) add('kind = ?', query.kind);
    if (query.errorCode !== undefined && Number.isFinite(query.errorCode)) add('error_code = ?', query.errorCode);
    if (query.hours) add('created_at >= ?', new Date(Date.now() - clampHours(query.hours) * 3_600_000).toISOString());
    if (query.before) add('created_at < ?', query.before);
    const q = query.q?.trim();
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      add(
        `(recipient LIKE ? ESCAPE '\\' OR wamid LIKE ? ESCAPE '\\' OR template_name LIKE ? ESCAPE '\\' OR error_detail LIKE ? ESCAPE '\\')`,
        like,
        like,
        like,
        like,
      );
    }
    const { results } = await ops
      .prepare(
        `SELECT * FROM wa_messages ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY created_at DESC LIMIT ?`,
      )
      .bind(...values, limit + 1)
      .all<Row>();
    const items = results.slice(0, limit).map((r) => ({
      id: String(r['id']),
      tenantId: String(r['tenant_id']),
      product: str(r['product']),
      phoneNumberId: String(r['phone_number_id']),
      recipient: String(r['recipient']),
      wamid: str(r['wamid']),
      kind: String(r['kind']),
      templateName: str(r['template_name']),
      status: String(r['status']),
      pricingCategory: str(r['pricing_category']),
      billable: r['billable'] === null || r['billable'] === undefined ? null : num(r['billable']) === 1,
      errorCode: r['error_code'] === null || r['error_code'] === undefined ? null : num(r['error_code']),
      errorDetail: str(r['error_detail']),
      createdAt: String(r['created_at']),
      updatedAt: String(r['updated_at']),
    }));
    return { items, nextBefore: results.length > limit ? items[items.length - 1]?.createdAt ?? null : null };
  }

  async templates(status?: string) {
    const ops = await this.readyOps();
    const { results } = await ops
      .prepare(
        `SELECT t.*, a.tenant_id AS tenant_id, a.name AS account_name FROM wa_templates t
         LEFT JOIN wa_accounts a ON a.waba_id = t.waba_id
         ${status ? 'WHERE t.status = ?' : ''} ORDER BY t.updated_at DESC LIMIT 500`,
      )
      .bind(...(status ? [status] : []))
      .all<Row>();
    return {
      items: results.map((r) => ({
        wabaId: String(r['waba_id']),
        tenantId: str(r['tenant_id']),
        accountName: str(r['account_name']),
        name: String(r['name']),
        language: String(r['language']),
        templateId: str(r['template_id']),
        category: str(r['category']),
        status: str(r['status']),
        quality: str(r['quality']),
        reason: str(r['reason']),
        updatedAt: String(r['updated_at']),
      })),
    };
  }

  /** Reads the number's current quality, limit and status from Meta and stores them. */
  async refreshNumber(phoneNumberId: string) {
    await this.readyOps();
    const number = await this.repo.findNumber(phoneNumberId);
    if (!number) throw new NotFoundException('WhatsApp numarası bulunamadı.');
    try {
      const token = await this.messaging.tokenFor(number);
      const info = await this.graph.getPhoneNumber(phoneNumberId, token);
      await this.repo.upsertNumber({
        ...number,
        displayPhone: info.display_phone_number ?? number.displayPhone,
        verifiedName: info.verified_name ?? number.verifiedName,
        nameStatus: info.name_status ?? number.nameStatus,
        qualityRating: info.quality_rating ?? number.qualityRating,
        messagingLimit: info.whatsapp_business_manager_messaging_limit ?? number.messagingLimit,
        status: info.status ?? number.status,
      });
    } catch (error) {
      const message = error instanceof WhatsappGraphError ? (error.details ?? error.message) : (error as Error).message;
      throw new BadRequestException(`Meta'dan okunamadı: ${message}`);
    }
    const { accounts, looseNumbers } = await this.accounts();
    const all = accounts.flatMap((a) => a.numbers).concat(looseNumbers);
    return { ok: true, number: all.find((n) => n.phoneNumberId === phoneNumberId) ?? null };
  }

  private async readyOps(): Promise<OpsDatabase> {
    const health = await this.health();
    if (!health.ready) {
      throw new BadRequestException(
        health.database
          ? `WhatsApp tabloları D1'de yok (${health.missingTables.join(', ')}). migrations/ops/0007_whatsapp.sql uygulanmalı.`
          : 'Operasyon veritabanı (D1) bağlı değil.',
      );
    }
    return opsDatabase() as OpsDatabase;
  }
}
