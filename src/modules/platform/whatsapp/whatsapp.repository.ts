import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { OpsDatabase, opsDatabase, opsValue } from '../../../shared/ops-db/ops-db';

/** D1 rows of migrations/ops/0007_whatsapp.sql. Nothing in this module touches Firestore. */
export type WaAccountKind = 'customer' | 'platform';

export interface WaAccount {
  wabaId: string;
  tenantId: string;
  kind: WaAccountKind;
  businessId: string | null;
  name: string | null;
  tokenEnc: string | null;
  tokenExpiresAt: string | null;
  hasPaymentMethod: boolean | null;
  onboarding: string | null;
  status: string;
  statusDetail: string | null;
  connectedAt: string;
  updatedAt: string;
}

export interface WaNumber {
  phoneNumberId: string;
  wabaId: string | null;
  tenantId: string;
  branchId: string | null;
  inboundProduct: string | null;
  products: string[];
  displayPhone: string | null;
  verifiedName: string | null;
  nameStatus: string | null;
  qualityRating: string | null;
  messagingLimit: string | null;
  status: string | null;
  pinEnc: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WaContact {
  phoneNumberId: string;
  waId: string;
  tenantId: string;
  profileName: string | null;
  lastInboundAt: string | null;
  marketingOptOut: boolean;
}

export interface NewWaMessage {
  id: string;
  tenantId: string;
  product: string | null;
  phoneNumberId: string;
  recipient: string;
  wamid: string | null;
  kind: string;
  templateName: string | null;
  status: string;
  errorCode?: number | null;
  errorDetail?: string | null;
  createdAt: string;
}

/**
 * Delivery statuses in the order they can only move forward. Meta may deliver `delivered` after
 * `read`, or the same status twice; a lower rank never overwrites a higher one. `failed` is final.
 */
export const MESSAGE_STATUS_RANK: Record<string, number> = {
  error: 0,
  accepted: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  played: 5,
  failed: 6,
};

/** Display numbers are kept as digits only, so webhook values (e.g. "90 850 555 00 00") match. */
export function phoneDigits(value: string | null | undefined): string | null {
  const digits = (value ?? '').replace(/\D/g, '');
  return digits || null;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function toAccount(r: Row): WaAccount {
  return {
    wabaId: String(r['waba_id']),
    tenantId: String(r['tenant_id']),
    kind: r['kind'] === 'platform' ? 'platform' : 'customer',
    businessId: str(r['business_id']),
    name: str(r['name']),
    tokenEnc: str(r['token_enc']),
    tokenExpiresAt: str(r['token_expires_at']),
    hasPaymentMethod: r['has_payment_method'] === null || r['has_payment_method'] === undefined ? null : Number(r['has_payment_method']) === 1,
    onboarding: str(r['onboarding']),
    status: String(r['status'] ?? 'active'),
    statusDetail: str(r['status_detail']),
    connectedAt: String(r['connected_at']),
    updatedAt: String(r['updated_at']),
  };
}

function parseProducts(value: unknown): string[] {
  try {
    const list = JSON.parse(String(value ?? '[]')) as unknown;
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}

function toNumber(r: Row): WaNumber {
  return {
    phoneNumberId: String(r['phone_number_id']),
    wabaId: str(r['waba_id']),
    tenantId: String(r['tenant_id']),
    branchId: str(r['branch_id']),
    inboundProduct: str(r['inbound_product']),
    products: parseProducts(r['products']),
    displayPhone: str(r['display_phone']),
    verifiedName: str(r['verified_name']),
    nameStatus: str(r['name_status']),
    qualityRating: str(r['quality_rating']),
    messagingLimit: str(r['messaging_limit']),
    status: str(r['status']),
    pinEnc: str(r['pin_enc']),
    createdAt: String(r['created_at']),
    updatedAt: String(r['updated_at']),
  };
}

@Injectable()
export class WhatsappRepository {
  available(): boolean {
    return opsDatabase() !== null;
  }

  private ops(): OpsDatabase {
    const ops = opsDatabase();
    if (!ops) throw new ServiceUnavailableException('WhatsApp için operasyon veritabanı (D1) gerekli.');
    return ops;
  }

  // ---- accounts -------------------------------------------------------------------------------

  async findAccount(wabaId: string): Promise<WaAccount | null> {
    const row = await this.ops().prepare('SELECT * FROM wa_accounts WHERE waba_id = ?').bind(wabaId).first<Row>();
    return row ? toAccount(row) : null;
  }

  async accountsOf(tenantId: string): Promise<WaAccount[]> {
    const { results } = await this.ops()
      .prepare('SELECT * FROM wa_accounts WHERE tenant_id = ? ORDER BY connected_at')
      .bind(tenantId)
      .all<Row>();
    return results.map(toAccount);
  }

  async upsertAccount(a: Omit<WaAccount, 'updatedAt'>, now = new Date().toISOString()): Promise<void> {
    await this.ops()
      .prepare(
        `INSERT INTO wa_accounts (waba_id, tenant_id, kind, business_id, name, token_enc, token_expires_at,
           has_payment_method, onboarding, status, status_detail, connected_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (waba_id) DO UPDATE SET tenant_id = excluded.tenant_id, kind = excluded.kind,
           business_id = excluded.business_id, name = excluded.name, token_enc = excluded.token_enc,
           token_expires_at = excluded.token_expires_at, has_payment_method = excluded.has_payment_method,
           onboarding = excluded.onboarding, status = excluded.status, status_detail = excluded.status_detail,
           updated_at = excluded.updated_at`,
      )
      .bind(
        a.wabaId,
        a.tenantId,
        a.kind,
        a.businessId,
        a.name,
        a.tokenEnc,
        a.tokenExpiresAt,
        opsValue(a.hasPaymentMethod),
        a.onboarding,
        a.status,
        a.statusDetail,
        a.connectedAt,
        now,
      )
      .run();
  }

  async setAccountStatus(wabaId: string, status: string | null, detail: string, now = new Date().toISOString()) {
    await this.ops()
      .prepare('UPDATE wa_accounts SET status = COALESCE(?, status), status_detail = ?, updated_at = ? WHERE waba_id = ?')
      .bind(status, detail, now, wabaId)
      .run();
  }

  // ---- numbers --------------------------------------------------------------------------------

  async findNumber(phoneNumberId: string): Promise<WaNumber | null> {
    const row = await this.ops()
      .prepare('SELECT * FROM wa_numbers WHERE phone_number_id = ?')
      .bind(phoneNumberId)
      .first<Row>();
    return row ? toNumber(row) : null;
  }

  /** Numbers of a tenant; with a product, only those that receive that product's messages. */
  async numbersOf(tenantId: string, filter: { branchId?: string; inboundProduct?: string } = {}): Promise<WaNumber[]> {
    const where = ['tenant_id = ?'];
    const values: string[] = [tenantId];
    if (filter.branchId !== undefined) {
      where.push('branch_id = ?');
      values.push(filter.branchId);
    }
    if (filter.inboundProduct !== undefined) {
      where.push('inbound_product = ?');
      values.push(filter.inboundProduct);
    }
    const { results } = await this.ops()
      .prepare(`SELECT * FROM wa_numbers WHERE ${where.join(' AND ')} ORDER BY created_at`)
      .bind(...values)
      .all<Row>();
    return results.map(toNumber);
  }

  async upsertNumber(n: Omit<WaNumber, 'createdAt' | 'updatedAt'>, now = new Date().toISOString()): Promise<void> {
    await this.ops()
      .prepare(
        `INSERT INTO wa_numbers (phone_number_id, waba_id, tenant_id, branch_id, inbound_product, products,
           display_phone, verified_name, name_status, quality_rating, messaging_limit, status, pin_enc,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (phone_number_id) DO UPDATE SET waba_id = excluded.waba_id, tenant_id = excluded.tenant_id,
           branch_id = excluded.branch_id, inbound_product = excluded.inbound_product, products = excluded.products,
           display_phone = excluded.display_phone, verified_name = excluded.verified_name,
           name_status = excluded.name_status, quality_rating = excluded.quality_rating,
           messaging_limit = excluded.messaging_limit, status = excluded.status, pin_enc = excluded.pin_enc,
           updated_at = excluded.updated_at`,
      )
      .bind(
        n.phoneNumberId,
        n.wabaId,
        n.tenantId,
        n.branchId,
        n.inboundProduct,
        JSON.stringify([...new Set(n.products)]),
        phoneDigits(n.displayPhone),
        n.verifiedName,
        n.nameStatus,
        n.qualityRating,
        n.messagingLimit,
        n.status,
        n.pinEnc,
        now,
        now,
      )
      .run();
  }

  async deleteNumber(phoneNumberId: string): Promise<boolean> {
    const res = await this.ops().prepare('DELETE FROM wa_numbers WHERE phone_number_id = ?').bind(phoneNumberId).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  /** phone_number_quality_update names the number by its display number, not its id. */
  async updateNumberLimit(
    wabaId: string,
    displayPhone: string,
    change: { messagingLimit?: string | null; qualityRating?: string | null },
    now = new Date().toISOString(),
  ): Promise<number> {
    const res = await this.ops()
      .prepare(
        `UPDATE wa_numbers SET messaging_limit = COALESCE(?, messaging_limit),
           quality_rating = COALESCE(?, quality_rating), updated_at = ?
         WHERE waba_id = ? AND display_phone = ?`,
      )
      .bind(change.messagingLimit ?? null, change.qualityRating ?? null, now, wabaId, phoneDigits(displayPhone))
      .run();
    return res.meta?.changes ?? 0;
  }

  // ---- contacts (24-hour window, opt-out) -----------------------------------------------------

  async touchContact(
    c: { phoneNumberId: string; waId: string; tenantId: string; profileName: string | null; at: string },
    now = new Date().toISOString(),
  ): Promise<void> {
    await this.ops()
      .prepare(
        `INSERT INTO wa_contacts (phone_number_id, wa_id, tenant_id, profile_name, last_inbound_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (phone_number_id, wa_id) DO UPDATE SET tenant_id = excluded.tenant_id,
           profile_name = COALESCE(excluded.profile_name, profile_name),
           last_inbound_at = MAX(COALESCE(last_inbound_at, ''), excluded.last_inbound_at),
           updated_at = excluded.updated_at`,
      )
      .bind(c.phoneNumberId, c.waId, c.tenantId, c.profileName, c.at, now)
      .run();
  }

  async findContact(phoneNumberId: string, waId: string): Promise<WaContact | null> {
    const r = await this.ops()
      .prepare('SELECT * FROM wa_contacts WHERE phone_number_id = ? AND wa_id = ?')
      .bind(phoneNumberId, waId)
      .first<Row>();
    if (!r) return null;
    return {
      phoneNumberId: String(r['phone_number_id']),
      waId: String(r['wa_id']),
      tenantId: String(r['tenant_id']),
      profileName: str(r['profile_name']),
      lastInboundAt: str(r['last_inbound_at']),
      marketingOptOut: Number(r['marketing_opt_out']) === 1,
    };
  }

  async setMarketingOptOut(
    phoneNumberId: string,
    waId: string,
    tenantId: string,
    optOut: boolean,
    now = new Date().toISOString(),
  ): Promise<void> {
    await this.ops()
      .prepare(
        `INSERT INTO wa_contacts (phone_number_id, wa_id, tenant_id, marketing_opt_out, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (phone_number_id, wa_id) DO UPDATE SET marketing_opt_out = excluded.marketing_opt_out,
           updated_at = excluded.updated_at`,
      )
      .bind(phoneNumberId, waId, tenantId, optOut ? 1 : 0, now)
      .run();
  }

  // ---- messages -------------------------------------------------------------------------------

  async insertMessage(m: NewWaMessage): Promise<void> {
    await this.ops()
      .prepare(
        `INSERT INTO wa_messages (id, tenant_id, product, phone_number_id, recipient, wamid, kind, template_name,
           status, status_rank, error_code, error_detail, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        m.id,
        m.tenantId,
        m.product,
        m.phoneNumberId,
        m.recipient,
        m.wamid,
        m.kind,
        m.templateName,
        m.status,
        MESSAGE_STATUS_RANK[m.status] ?? 0,
        m.errorCode ?? null,
        m.errorDetail ?? null,
        m.createdAt,
        m.createdAt,
      )
      .run();
  }

  /** Applies a status webhook; returns false when the message is unknown or the status is older. */
  async applyStatus(
    wamid: string,
    s: {
      status: string;
      pricingCategory?: string | null;
      billable?: boolean | null;
      errorCode?: number | null;
      errorDetail?: string | null;
    },
    now = new Date().toISOString(),
  ): Promise<boolean> {
    const rank = MESSAGE_STATUS_RANK[s.status];
    if (rank === undefined) return false;
    const res = await this.ops()
      .prepare(
        `UPDATE wa_messages SET status = ?, status_rank = ?,
           pricing_category = COALESCE(?, pricing_category), billable = COALESCE(?, billable),
           error_code = COALESCE(?, error_code), error_detail = COALESCE(?, error_detail), updated_at = ?
         WHERE wamid = ? AND status_rank < ?`,
      )
      .bind(
        s.status,
        rank,
        s.pricingCategory ?? null,
        opsValue(s.billable),
        s.errorCode ?? null,
        s.errorDetail ?? null,
        now,
        wamid,
        rank,
      )
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // ---- templates ------------------------------------------------------------------------------

  /** Records what a template webhook says; fields left undefined keep their stored value. */
  async upsertTemplate(
    t: {
      wabaId: string;
      name: string;
      language: string;
      templateId?: string | null;
      category?: string | null;
      status?: string | null;
      quality?: string | null;
      reason?: string | null;
    },
    now = new Date().toISOString(),
  ): Promise<void> {
    await this.ops()
      .prepare(
        `INSERT INTO wa_templates (waba_id, name, language, template_id, category, status, quality, reason, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (waba_id, name, language) DO UPDATE SET
           template_id = COALESCE(excluded.template_id, template_id),
           category = COALESCE(excluded.category, category),
           status = COALESCE(excluded.status, status),
           quality = COALESCE(excluded.quality, quality),
           reason = COALESCE(excluded.reason, reason),
           updated_at = excluded.updated_at`,
      )
      .bind(
        t.wabaId,
        t.name,
        t.language,
        t.templateId ?? null,
        t.category ?? null,
        t.status ?? null,
        t.quality ?? null,
        t.reason ?? null,
        now,
      )
      .run();
  }

  async findTemplate(wabaId: string, name: string, language: string) {
    return this.ops()
      .prepare('SELECT * FROM wa_templates WHERE waba_id = ? AND name = ? AND language = ?')
      .bind(wabaId, name, language)
      .first<Row>();
  }

  // ---- webhook de-duplication -----------------------------------------------------------------

  /** True the first time a key is seen; Meta retries and may repeat events. */
  async claimEvent(key: string, now = new Date().toISOString()): Promise<boolean> {
    const res = await this.ops()
      .prepare('INSERT OR IGNORE INTO wa_webhook_events (event_key, received_at) VALUES (?, ?)')
      .bind(key, now)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  /** Removes everything of a tenant (tenant deletion): tokens first of all. */
  async purgeTenant(tenantId: string): Promise<void> {
    const ops = this.ops();
    await ops.batch([
      ops.prepare('DELETE FROM wa_templates WHERE waba_id IN (SELECT waba_id FROM wa_accounts WHERE tenant_id = ?)').bind(tenantId),
      ops.prepare('DELETE FROM wa_accounts WHERE tenant_id = ?').bind(tenantId),
      ops.prepare('DELETE FROM wa_numbers WHERE tenant_id = ?').bind(tenantId),
      ops.prepare('DELETE FROM wa_contacts WHERE tenant_id = ?').bind(tenantId),
      ops.prepare('DELETE FROM wa_messages WHERE tenant_id = ?').bind(tenantId),
    ]);
  }
}
