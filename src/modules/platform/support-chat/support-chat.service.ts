import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ProductModule } from '../../../shared/authorization/constants';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { ROOT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { issueLiveTicket, liveHubAvailable, publishLive } from '../../../shared/live/live-hub';
import { OpsDatabase, opsDatabase, opsId, OpsValue } from '../../../shared/ops-db/ops-db';
import { TenantStore } from '../../../shared/tenancy/tenant.context';
import { PRODUCT_LABELS, resolveTicketProduct, UNKNOWN_GROUP } from '../tickets/ticket-grouping';
import { SupportChatStatus } from './dto';

/**
 * Canlı destek: a chat between a product's staff user and the Odivon support team, shared by
 * every product that signs in through MainAPI (GYM, Vet, Diet…). Rows live in D1
 * (migrations/ops/0005), never in Firestore; the only Firestore read is the tenant name when a
 * conversation starts. Each new message sends a live signal (ids only), and the screens refetch:
 *   - to the panel: hub `__platform__`, topic `support.inbox`
 *   - to the user:  their tenant hub, topics `support.chat` and `support.chat:{conversationId}`
 *   - to a landing-page visitor (channel 'web'): hub `__visitors__`, topic `support.visitor:{id}`
 */
export const PLATFORM_LIVE_HUB = '__platform__';
export const SUPPORT_INBOX_TOPIC = 'support.inbox';
export const VISITOR_LIVE_HUB = '__visitors__';
/** tenant_id of landing-page visitor conversations (they belong to no tenant). */
export const VISITOR_TENANT = '__visitor__';
export const VISITOR_TENANT_NAME = 'Tanıtım sayfası ziyaretçisi';
/** Product codes a landing page may send: every Odivon product, not only MainAPI's modules. */
export const PRODUCT_CODE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const PREVIEW_LENGTH = 160;
const LIST_LIMIT = 500;
const MESSAGE_PAGE = 200;

export type SupportAuthor = 'user' | 'agent' | 'system';
export type SupportChannel = 'app' | 'web';

export interface SupportConversation {
  id: string;
  tenantId: string;
  tenantName: string | null;
  product: string | null;
  productLabel: string | null;
  /** app: a signed-in product user; web: a visitor of the product's landing page. */
  channel: SupportChannel;
  pageUrl: string | null;
  userId: string;
  userName: string | null;
  userEmail: string | null;
  subject: string | null;
  status: SupportChatStatus;
  assignedTo: string | null;
  unreadAgent: number;
  unreadUser: number;
  messageCount: number;
  lastMessageAt: string;
  lastMessagePreview: string | null;
  lastAuthor: SupportAuthor | null;
  createdAt: string;
  closedAt: string | null;
}

export interface SupportMessage {
  id: string;
  conversationId: string;
  author: SupportAuthor;
  authorId: string | null;
  authorName: string | null;
  body: string;
  createdAt: string;
}

export interface SupportChatGroup {
  key: string;
  label: string;
  total: number;
  open: number;
  unread: number;
}

type Row = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const num = (value: unknown): number => (typeof value === 'number' ? value : Number(value ?? 0) || 0);

function toConversation(row: Row): SupportConversation {
  const product = text(row['product']);
  return {
    id: String(row['id']),
    tenantId: String(row['tenant_id']),
    tenantName: text(row['tenant_name']),
    product,
    productLabel: product ? productLabel(product) : null,
    channel: row['channel'] === 'web' ? 'web' : 'app',
    pageUrl: text(row['page_url']),
    userId: String(row['user_id']),
    userName: text(row['user_name']),
    userEmail: text(row['user_email']),
    subject: text(row['subject']),
    status: row['status'] === 'closed' ? 'closed' : 'open',
    assignedTo: text(row['assigned_to']),
    unreadAgent: num(row['unread_agent']),
    unreadUser: num(row['unread_user']),
    messageCount: num(row['message_count']),
    lastMessageAt: String(row['last_message_at']),
    lastMessagePreview: text(row['last_message_preview']),
    lastAuthor: text(row['last_author']) as SupportAuthor | null,
    createdAt: String(row['created_at']),
    closedAt: text(row['closed_at']),
  };
}

function toMessage(row: Row): SupportMessage {
  return {
    id: String(row['id']),
    conversationId: String(row['conversation_id']),
    author: (text(row['author']) ?? 'user') as SupportAuthor,
    authorId: text(row['author_id']),
    authorName: text(row['author_name']),
    body: String(row['body']),
    createdAt: String(row['created_at']),
  };
}

let lastIdTime = 0;
let idSeq = 0;
/**
 * Like opsId (base36 time first, so ids sort by creation), plus a per-isolate sequence so two
 * messages written in the same millisecond keep their order.
 */
function nextMessageId(now = Date.now()): string {
  const time = Math.max(now, lastIdTime);
  idSeq = time === lastIdTime ? idSeq + 1 : 0;
  lastIdTime = time;
  const random = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  return `${time.toString(36).padStart(9, '0')}${idSeq.toString(36).padStart(4, '0')}${random}`;
}

/** Landing-page product codes that are not MainAPI modules (odivon.com /urunler). */
const EXTRA_PRODUCT_LABELS: Record<string, string> = {
  odivon: 'Odivon (genel)',
  erp: 'Odivon ERP',
  'fatura-pro': 'Fatura Pro',
  school: 'Okul',
  api: 'Odivon API',
  'samo-int': 'Samo International',
  ikimiz: 'İkimiz',
};

export function productLabel(code: string): string {
  return PRODUCT_LABELS[code as ProductModule] ?? EXTRA_PRODUCT_LABELS[code] ?? code;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Only http(s) pages, without query or fragment (no tracking ids or tokens in the panel). */
function cleanPageUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return `${url.origin}${url.pathname}`.slice(0, 300);
  } catch {
    return null;
  }
}

function preview(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > PREVIEW_LENGTH ? `${flat.slice(0, PREVIEW_LENGTH - 1)}…` : flat;
}

/** Gym / diet portal members talk to their business, not to Odivon. */
function staffOnly(user: TenantStore): void {
  if (user.accountType === 'gym_member' || user.accountType === 'diet_member' || user.accountType === 'pet_owner') {
    throw new ForbiddenException('Canlı destek yalnızca işletme kullanıcıları içindir.');
  }
}

/** What a visitor may see of their own conversation (no internal ids, notes or assignee). */
export interface VisitorConversation {
  id: string;
  product: string | null;
  productLabel: string | null;
  status: SupportChatStatus;
  unreadUser: number;
  name: string | null;
  email: string | null;
  createdAt: string;
}

function toVisitorView(c: SupportConversation): VisitorConversation {
  return {
    id: c.id,
    product: c.product,
    productLabel: c.productLabel,
    status: c.status,
    unreadUser: c.unreadUser,
    name: c.userName,
    email: c.userEmail,
    createdAt: c.createdAt,
  };
}

@Injectable()
export class SupportChatService {
  constructor(private readonly firebase: FirebaseService) {}

  private db(): OpsDatabase {
    const db = opsDatabase();
    if (!db) throw new ServiceUnavailableException('Canlı destek bu ortamda kapalı (operasyon veritabanı yok).');
    return db;
  }

  // ─── Product user side ─────────────────────────────────────────────────────

  async listMine(user: TenantStore): Promise<SupportConversation[]> {
    staffOnly(user);
    const { results } = await this.db()
      .prepare(
        'SELECT * FROM support_conversations WHERE tenant_id = ? AND user_id = ? ORDER BY last_message_at DESC LIMIT 50',
      )
      .bind(user.tenantId, user.userId)
      .all<Row>();
    return results.map(toConversation);
  }

  /**
   * Starts a chat, or continues the user's open chat for the same product so one person does not
   * leave a trail of half-finished conversations.
   */
  async start(
    user: TenantStore,
    input: { message: string; product?: ProductModule; subject?: string },
  ): Promise<{ conversation: SupportConversation; messages: SupportMessage[] }> {
    staffOnly(user);
    const db = this.db();
    const product = resolveTicketProduct(input.product, user.modules);
    const open = await db
      .prepare(
        `SELECT * FROM support_conversations WHERE tenant_id = ? AND user_id = ? AND status = 'open'
         AND COALESCE(product, '') = ? ORDER BY last_message_at DESC LIMIT 1`,
      )
      .bind(user.tenantId, user.userId, product ?? '')
      .first<Row>();
    if (open) {
      await this.userMessage(user, String(open['id']), input.message);
      return { conversation: await this.mustGet(String(open['id'])), messages: await this.messages(String(open['id'])) };
    }

    const now = new Date().toISOString();
    const id = opsId();
    const body = input.message.trim();
    const tenantName = await this.tenantName(user.tenantId);
    await db.batch([
      db
        .prepare(
          `INSERT INTO support_conversations (id, tenant_id, tenant_name, product, user_id, user_name, user_email, subject,
           status, unread_agent, unread_user, message_count, last_message_at, last_message_preview, last_author, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', 1, 0, 1, ?, ?, 'user', ?)`,
        )
        .bind(
          id,
          user.tenantId,
          tenantName,
          product,
          user.userId,
          user.displayName ?? null,
          user.email || null,
          input.subject?.trim() || null,
          now,
          preview(body),
          now,
        ),
      this.insertMessage(db, id, 'user', user.userId, user.displayName || user.email || null, body, now),
    ]);
    this.signalPanel(id, user.tenantId, product);
    return { conversation: await this.mustGet(id), messages: await this.messages(id) };
  }

  async userMessages(user: TenantStore, conversationId: string, after?: string): Promise<SupportMessage[]> {
    await this.own(user, conversationId);
    return this.messages(conversationId, after);
  }

  async userMessage(user: TenantStore, conversationId: string, body: string): Promise<SupportMessage> {
    const conversation = await this.own(user, conversationId);
    const db = this.db();
    const now = new Date().toISOString();
    const clean = body.trim();
    const insert = this.insertMessage(db, conversationId, 'user', user.userId, user.displayName || user.email || null, clean, now);
    await db.batch([
      insert,
      // Writing again reopens a closed chat.
      db
        .prepare(
          `UPDATE support_conversations SET status = 'open', closed_at = NULL, unread_agent = unread_agent + 1,
           message_count = message_count + 1, last_message_at = ?, last_message_preview = ?, last_author = 'user' WHERE id = ?`,
        )
        .bind(now, preview(clean), conversationId),
    ]);
    this.signalPanel(conversationId, conversation.tenantId, conversation.product);
    return (await this.messages(conversationId)).at(-1)!;
  }

  async userRead(user: TenantStore, conversationId: string): Promise<{ ok: true }> {
    await this.own(user, conversationId);
    await this.db().prepare('UPDATE support_conversations SET unread_user = 0 WHERE id = ?').bind(conversationId).run();
    return { ok: true };
  }

  // ─── Management panel side ────────────────────────────────────────────────

  async list(params: { product?: string; tenantId?: string; status?: string; search?: string }): Promise<{
    conversations: SupportConversation[];
    groups: { products: SupportChatGroup[]; tenants: SupportChatGroup[] };
    totals: { total: number; open: number; unread: number };
  }> {
    const db = this.db();
    // Groups follow the status + search filters, not the product/tenant pick itself (as on /tickets).
    const base: string[] = [];
    const baseValues: OpsValue[] = [];
    if (params.status === 'open' || params.status === 'closed') {
      base.push('status = ?');
      baseValues.push(params.status);
    }
    const q = params.search?.trim().toLowerCase();
    if (q) {
      base.push(
        "(LOWER(COALESCE(tenant_name,'')) LIKE ? OR LOWER(COALESCE(user_name,'')) LIKE ? OR LOWER(COALESCE(user_email,'')) LIKE ? OR LOWER(COALESCE(subject,'')) LIKE ? OR LOWER(COALESCE(last_message_preview,'')) LIKE ?)",
      );
      baseValues.push(...Array(5).fill(`%${q}%`));
    }
    const where = [...base];
    const values = [...baseValues];
    if (params.product && params.product !== 'all') {
      if (params.product === UNKNOWN_GROUP) where.push('product IS NULL');
      else {
        where.push('product = ?');
        values.push(params.product);
      }
    }
    if (params.tenantId && params.tenantId !== 'all') {
      where.push('tenant_id = ?');
      values.push(params.tenantId);
    }
    const clause = (parts: string[]) => (parts.length ? `WHERE ${parts.join(' AND ')}` : '');
    const counts = "COUNT(*) AS total, SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open, SUM(CASE WHEN unread_agent > 0 THEN 1 ELSE 0 END) AS unread";

    const [list, products, tenants, totals] = await Promise.all([
      db
        .prepare(`SELECT * FROM support_conversations ${clause(where)} ORDER BY unread_agent > 0 DESC, last_message_at DESC LIMIT ${LIST_LIMIT}`)
        .bind(...values)
        .all<Row>(),
      db
        .prepare(`SELECT product AS key, ${counts} FROM support_conversations ${clause(base)} GROUP BY product`)
        .bind(...baseValues)
        .all<Row>(),
      db
        .prepare(`SELECT tenant_id AS key, MAX(tenant_name) AS label, ${counts} FROM support_conversations ${clause(base)} GROUP BY tenant_id`)
        .bind(...baseValues)
        .all<Row>(),
      db.prepare(`SELECT ${counts} FROM support_conversations ${clause(base)}`).bind(...baseValues).first<Row>(),
    ]);

    const group = (row: Row, label: string): SupportChatGroup => ({
      key: text(row['key']) ?? UNKNOWN_GROUP,
      label,
      total: num(row['total']),
      open: num(row['open']),
      unread: num(row['unread']),
    });
    const sortGroups = (groups: SupportChatGroup[]) =>
      groups.sort((a, b) => b.unread - a.unread || b.open - a.open || a.label.localeCompare(b.label, 'tr'));
    return {
      conversations: list.results.map(toConversation),
      groups: {
        products: sortGroups(
          products.results.map((row) => {
            const key = text(row['key']);
            return group(row, key ? productLabel(key) : 'Ürün belirtilmemiş');
          }),
        ),
        tenants: sortGroups(tenants.results.map((row) => group(row, text(row['label']) ?? String(row['key'])))),
      },
      totals: { total: num(totals?.['total']), open: num(totals?.['open']), unread: num(totals?.['unread']) },
    };
  }

  async get(conversationId: string): Promise<{ conversation: SupportConversation; messages: SupportMessage[] }> {
    return { conversation: await this.mustGet(conversationId), messages: await this.messages(conversationId) };
  }

  async agentMessages(conversationId: string, after?: string): Promise<SupportMessage[]> {
    await this.mustGet(conversationId);
    return this.messages(conversationId, after);
  }

  async agentReply(conversationId: string, agent: { uid: string; email: string }, body: string): Promise<SupportMessage> {
    const conversation = await this.mustGet(conversationId);
    const db = this.db();
    const now = new Date().toISOString();
    const clean = body.trim();
    await db.batch([
      this.insertMessage(db, conversationId, 'agent', agent.uid, 'Odivon Destek', clean, now),
      db
        .prepare(
          `UPDATE support_conversations SET status = 'open', closed_at = NULL, unread_agent = 0, unread_user = unread_user + 1,
           message_count = message_count + 1, last_message_at = ?, last_message_preview = ?, last_author = 'agent',
           assigned_to = COALESCE(assigned_to, ?) WHERE id = ?`,
        )
        .bind(now, preview(clean), agent.email || agent.uid, conversationId),
    ]);
    this.signalUser(conversation);
    this.signalPanel(conversationId, conversation.tenantId, conversation.product);
    return (await this.messages(conversationId)).at(-1)!;
  }

  async agentRead(conversationId: string): Promise<{ ok: true }> {
    await this.mustGet(conversationId);
    await this.db().prepare('UPDATE support_conversations SET unread_agent = 0 WHERE id = ?').bind(conversationId).run();
    this.signalPanel(conversationId, null, null);
    return { ok: true };
  }

  async update(
    conversationId: string,
    agent: { uid: string; email: string },
    patch: { status?: SupportChatStatus; product?: ProductModule },
  ): Promise<SupportConversation> {
    const conversation = await this.mustGet(conversationId);
    const db = this.db();
    const now = new Date().toISOString();
    const statements = [];
    if (patch.product !== undefined) {
      statements.push(db.prepare('UPDATE support_conversations SET product = ? WHERE id = ?').bind(patch.product, conversationId));
    }
    if (patch.status && patch.status !== conversation.status) {
      const closing = patch.status === 'closed';
      statements.push(
        db
          .prepare('UPDATE support_conversations SET status = ?, closed_at = ?, unread_agent = CASE WHEN ? THEN 0 ELSE unread_agent END WHERE id = ?')
          .bind(patch.status, closing ? now : null, closing ? 1 : 0, conversationId),
        this.insertMessage(
          db,
          conversationId,
          'system',
          agent.uid,
          'Odivon Destek',
          closing ? 'Görüşme destek ekibi tarafından kapatıldı.' : 'Görüşme yeniden açıldı.',
          now,
        ),
      );
    }
    if (!statements.length) return conversation;
    await db.batch(statements);
    const updated = await this.mustGet(conversationId);
    this.signalUser(updated);
    this.signalPanel(conversationId, updated.tenantId, updated.product);
    return updated;
  }

  // ─── Landing-page visitors (no sign-in) ───────────────────────────────────

  /**
   * A visitor starts a chat from a product's landing page. The answer carries a secret token the
   * widget keeps in localStorage; every later call must send it (X-Visitor-Token).
   */
  async startVisitor(input: {
    product: string;
    message: string;
    name?: string;
    email?: string;
    pageUrl?: string;
  }): Promise<{ conversation: VisitorConversation; messages: SupportMessage[]; token: string }> {
    const db = this.db();
    const product = input.product.trim().toLowerCase();
    if (!PRODUCT_CODE.test(product)) throw new ForbiddenException('Geçersiz ürün kodu.');
    const now = new Date().toISOString();
    const id = opsId();
    const visitorId = `v_${randomBytes(9).toString('hex')}`;
    const token = randomBytes(24).toString('hex');
    const body = input.message.trim();
    const name = input.name?.trim() || null;
    const email = input.email?.trim().toLowerCase() || null;
    await db.batch([
      db
        .prepare(
          `INSERT INTO support_conversations (id, tenant_id, tenant_name, product, user_id, user_name, user_email, subject,
           status, unread_agent, unread_user, message_count, last_message_at, last_message_preview, last_author, created_at,
           channel, visitor_token_hash, page_url)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'open', 1, 0, 1, ?, ?, 'user', ?, 'web', ?, ?)`,
        )
        .bind(
          id,
          VISITOR_TENANT,
          VISITOR_TENANT_NAME,
          product,
          visitorId,
          name,
          email,
          now,
          preview(body),
          now,
          hashToken(token),
          cleanPageUrl(input.pageUrl),
        ),
      this.insertMessage(db, id, 'user', visitorId, name, body, now),
    ]);
    this.signalPanel(id, VISITOR_TENANT, product);
    return { conversation: toVisitorView(await this.mustGet(id)), messages: await this.messages(id), token };
  }

  async visitorConversation(id: string, token: string): Promise<{ conversation: VisitorConversation; messages: SupportMessage[] }> {
    const conversation = await this.visitor(id, token);
    return { conversation: toVisitorView(conversation), messages: await this.messages(id) };
  }

  async visitorMessages(id: string, token: string, after?: string): Promise<SupportMessage[]> {
    await this.visitor(id, token);
    return this.messages(id, after);
  }

  async visitorMessage(id: string, token: string, body: string): Promise<SupportMessage> {
    const conversation = await this.visitor(id, token);
    const db = this.db();
    const now = new Date().toISOString();
    const clean = body.trim();
    await db.batch([
      this.insertMessage(db, id, 'user', conversation.userId, conversation.userName, clean, now),
      db
        .prepare(
          `UPDATE support_conversations SET status = 'open', closed_at = NULL, unread_agent = unread_agent + 1,
           message_count = message_count + 1, last_message_at = ?, last_message_preview = ?, last_author = 'user' WHERE id = ?`,
        )
        .bind(now, preview(clean), id),
    ]);
    this.signalPanel(id, VISITOR_TENANT, conversation.product);
    return (await this.messages(id)).at(-1)!;
  }

  /** The visitor leaves (or corrects) a name / e-mail so the team can answer later by mail. */
  async visitorContact(id: string, token: string, contact: { name?: string; email?: string }): Promise<VisitorConversation> {
    await this.visitor(id, token);
    await this.db()
      .prepare('UPDATE support_conversations SET user_name = COALESCE(?, user_name), user_email = COALESCE(?, user_email) WHERE id = ?')
      .bind(contact.name?.trim() || null, contact.email?.trim().toLowerCase() || null, id)
      .run();
    const updated = await this.mustGet(id);
    this.signalPanel(id, VISITOR_TENANT, updated.product);
    return toVisitorView(updated);
  }

  async visitorRead(id: string, token: string): Promise<{ ok: true }> {
    await this.visitor(id, token);
    await this.db().prepare('UPDATE support_conversations SET unread_user = 0 WHERE id = ?').bind(id).run();
    return { ok: true };
  }

  /** A 60-second socket ticket for the visitor's own conversation (hub `__visitors__`). */
  async visitorLiveTicket(id: string, token: string): Promise<{ ticket: string; expiresAt: string; path: string }> {
    await this.visitor(id, token);
    if (!liveHubAvailable()) throw new ServiceUnavailableException('Canlı kanal kapalı; yoklama ile devam edin.');
    const issued = await issueLiveTicket(VISITOR_LIVE_HUB, id, [`support.visitor:${id}`]);
    return {
      ticket: issued.ticket,
      expiresAt: issued.expiresAt,
      path: `/api/v1/live/socket?ticket=${encodeURIComponent(issued.ticket)}`,
    };
  }

  private async visitor(id: string, token: string | undefined): Promise<SupportConversation> {
    if (!token) throw new UnauthorizedException('Ziyaretçi anahtarı eksik.');
    const row = await this.db()
      .prepare("SELECT * FROM support_conversations WHERE id = ? AND channel = 'web'")
      .bind(id)
      .first<Row>();
    const hash = text(row?.['visitor_token_hash']);
    if (!row || !hash || !sameHash(hash, hashToken(token))) throw new NotFoundException('Görüşme bulunamadı.');
    return toConversation(row);
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private insertMessage(
    db: OpsDatabase,
    conversationId: string,
    author: SupportAuthor,
    authorId: string | null,
    authorName: string | null,
    body: string,
    at: string,
  ) {
    return db
      .prepare(
        'INSERT INTO support_messages (conversation_id, id, author, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(conversationId, nextMessageId(), author, authorId, authorName, body, at);
  }

  private async messages(conversationId: string, after?: string): Promise<SupportMessage[]> {
    const db = this.db();
    const { results } = after
      ? await db
          .prepare(
            `SELECT * FROM support_messages WHERE conversation_id = ? AND id > ? ORDER BY id ASC LIMIT ${MESSAGE_PAGE}`,
          )
          .bind(conversationId, after)
          .all<Row>()
      : // The latest page, oldest first.
        await db
          .prepare(
            `SELECT * FROM (SELECT * FROM support_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ${MESSAGE_PAGE}) ORDER BY id ASC`,
          )
          .bind(conversationId)
          .all<Row>();
    return results.map(toMessage);
  }

  private async mustGet(conversationId: string): Promise<SupportConversation> {
    const row = await this.db().prepare('SELECT * FROM support_conversations WHERE id = ?').bind(conversationId).first<Row>();
    if (!row) throw new NotFoundException('Destek görüşmesi bulunamadı.');
    return toConversation(row);
  }

  /** The user's own conversation; others' (even in the same tenant) are refused. */
  private async own(user: TenantStore, conversationId: string): Promise<SupportConversation> {
    staffOnly(user);
    const conversation = await this.mustGet(conversationId);
    if (conversation.tenantId !== user.tenantId || conversation.userId !== user.userId) {
      throw new ForbiddenException('Bu destek görüşmesine erişiminiz yok.');
    }
    return conversation;
  }

  private async tenantName(tenantId: string): Promise<string | null> {
    try {
      const doc = await this.firebase.db.collection(ROOT_COLLECTION.tenants).doc(tenantId).get();
      const name = doc.exists ? doc.data()?.['name'] : null;
      return typeof name === 'string' && name ? name : null;
    } catch {
      return null;
    }
  }

  private signalPanel(conversationId: string, tenantId: string | null, product: string | null): void {
    publishLive(PLATFORM_LIVE_HUB, [SUPPORT_INBOX_TOPIC], { conversationId, tenantId, product });
  }

  private signalUser(conversation: SupportConversation): void {
    if (conversation.channel === 'web') {
      publishLive(VISITOR_LIVE_HUB, [`support.visitor:${conversation.id}`], { conversationId: conversation.id });
      return;
    }
    publishLive(conversation.tenantId, ['support.chat', `support.chat:${conversation.id}`], {
      conversationId: conversation.id,
      userId: conversation.userId,
    });
  }
}
