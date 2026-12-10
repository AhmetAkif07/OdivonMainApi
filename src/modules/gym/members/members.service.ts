import { CHANGES_OVERLAP_MS, MAX_CHANGES } from '../shared/changes';
import { Logger } from '@nestjs/common';
import { runInBackground } from '../../../shared/http/background';
import { MemberCrmService } from './member-crm.service';
import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { paginateInMemory } from '../../../shared/http/paginate-memory';
import { PaginatedResult } from '../../../shared/http/paginated.result';
import { MAX_PAGE_LIMIT, resolveLimit } from '../../../shared/http/paging.dto';
import { GymReceivablesService, OpeningSaleInput } from '../ops/receivables.service';
import { GymCommerceService } from '../ops/commerce.service';
import {
  CancelMemberDto,
  CreateMemberDto,
  FreezeMemberDto,
  ListMembersQueryDto,
  RenewMemberDto,
  UpdateMemberDto,
} from './member.dto';
import { AccessSyncService } from '../access/access-sync.service';
import { GymMember } from './member.entity';
import { MembersRepository } from './members.repository';

@Injectable()
export class MembersService {
  private readonly logger = new Logger(MembersService.name);

  constructor(
    private readonly members: MembersRepository,
    private readonly accessSync: AccessSyncService,
    private readonly moduleRef: ModuleRef,
  ) {}

  /**
   * Creates the member and, for an active membership, settles the package sold with it: the paid
   * amount goes to accounting and an unpaid remainder becomes debt (see `openingSale`).
   */
  async create(dto: CreateMemberDto) {
    const sale = openingSaleOf(dto);
    const receivables = sale ? this.receivables() : null;
    if (sale && receivables) {
      // Reject a bad price/date before the login account is created.
      await receivables.assertOpeningSale(sale);
    }
    const created = await this.members.create(dto);
    const member = sale && receivables ? await receivables.openingSale(created, sale) : created;

    if (member?.email) {
      this.sendMemberWelcomeSafely(member, dto.password);
    }

    return this.synced(member);
  }

  /** Resolved lazily: the ops module (receivables) already depends on this module. */
  private receivables(): GymReceivablesService {
    return this.moduleRef.get(GymReceivablesService, { strict: false });
  }

  getById(id: string) {
    return this.members.getByIdOrThrow(id);
  }

  async list(query: ListMembersQueryDto) {
    const unfiltered = !query.q && !query.status && query.archived === undefined && !query.endsAfter && !query.endsBefore;
    const afterId = decodeMemberCursor(query.cursor);
    if (unfiltered && (!query.cursor || afterId)) {
      // The panel loads every member page by page: read only one page of documents per request.
      const limit = resolveLimit(query.limit ?? MAX_PAGE_LIMIT);
      const page = await this.members.pageById(limit, afterId ?? undefined);
      return new PaginatedResult(page.items, limit, page.hasMore && page.lastId ? encodeMemberCursor(page.lastId) : null);
    }
    const items = await this.members.list(query);
    return paginateInMemory(items, query.limit ?? 100, query.cursor);
  }

  /**
   * What changed since the panel's last look (`since` is the cursor it got from the previous answer).
   * A write is stamped with `updatedAt` before it commits, so a slow write can land with a time just
   * before the cursor; the window below reads those again (the panel merges by id).
   */
  async changes(since: string) {
    const from = new Date(Date.parse(since) - CHANGES_OVERLAP_MS).toISOString();
    const { items, complete } = await this.members.changedSince(from, MAX_CHANGES);
    const cursor = items.reduce((latest, item) => (String(item.updatedAt ?? '') > latest ? String(item.updatedAt) : latest), since);
    return { items, complete, cursor };
  }

  async update(id: string, dto: UpdateMemberDto) {
    return this.synced(await this.members.update(id, dto));
  }

  async remove(id: string) {
    const member = await this.members.getByIdOrThrow(id);
    await this.members.softDelete(id);
    await this.synced({ ...member, deletedAt: new Date().toISOString() });
    return { id };
  }

  /**
   * Staff renewal with a free-form package (member detail / Abonelikler screen). The price paid is
   * booked as `membership` income in the ledger (kasa) with its payment method; a wallet payment is
   * debited first, so an insufficient balance fails before the membership moves.
   */
  async renew(id: string, dto: RenewMemberDto) {
    let member = await this.members.getByIdOrThrow(id);
    const amount = Math.round(Number(dto.price ?? 0) * 100) / 100;
    const method = dto.paymentMethod ?? 'cash';
    const book = dto.recordAccounting !== false && amount > 0;
    const commerce = book ? this.commerce() : null;
    const description = `${dto.packageName} yenileme (${dto.durationDays} gün)`;
    if (commerce && method === 'wallet') {
      await commerce.adjustWallet({
        userId: id,
        walletType: 'debit',
        amount,
        description,
        referenceType: 'membership',
        paymentMethod: 'wallet',
      });
      member = await this.members.getByIdOrThrow(id);
    }
    const base = membershipEndDate(member.membershipEndsAt);
    base.setDate(base.getDate() + dto.durationDays);
    const note = `[Abonelik Yenileme]: ${dto.packageName} (${dto.durationDays} gün)`;
    const saved = await this.saveSynced({
      ...member,
      membershipStatus: 'active',
      packageLabel: dto.packageName,
      ...(amount > 0 ? { packagePrice: amount } : {}),
      membershipEndsAt: base.toISOString(),
      notes: joinNotes(member.notes, dto.notes ? `${note} - ${dto.notes}` : note),
    });
    if (commerce) {
      await commerce.recordMembershipIncome({ userId: id, amount, paymentMethod: method, description, referenceId: id });
    }
    return saved;
  }

  /** Resolved lazily, like receivables: the ops module already depends on this module. */
  private commerce(): GymCommerceService {
    return this.moduleRef.get(GymCommerceService, { strict: false });
  }

  async freeze(id: string, dto: FreezeMemberDto) {
    const member = await this.members.getByIdOrThrow(id);
    const base = membershipEndDate(member.membershipEndsAt);
    base.setDate(base.getDate() + dto.freezeDays);
    const note = `[Donduruldu]: ${dto.freezeDays} gün (${dto.reason || 'Üye talebi'})`;
    return this.saveSynced({
      ...member,
      membershipEndsAt: base.toISOString(),
      notes: joinNotes(member.notes, note),
    });
  }

  async cancel(id: string, dto: CancelMemberDto) {
    const member = await this.members.getByIdOrThrow(id);
    const note = `[İptal Edildi]: ${dto.reason || 'Yönetici tarafından iptal edildi.'}`;
    return this.saveSynced({
      ...member,
      membershipStatus: 'cancelled',
      notes: joinNotes(member.notes, note),
    });
  }

  private async saveSynced(member: GymMember) {
    return this.synced(await this.members.save(member));
  }

  /** Recomputes the member's desired state on every user-sync capable turnstile. */
  private async synced<T extends GymMember>(member: T): Promise<T> {
    await this.accessSync.syncMemberSafely(member);
    return member;
  }

  /** Fire-and-forget on sign-up; the CRM service sends and records it (also kept alive on Workers). */
  private sendMemberWelcomeSafely(member: GymMember, rawPassword?: string) {
    let crm: MemberCrmService | null = null;
    try {
      crm = this.moduleRef.get(MemberCrmService, { strict: false });
    } catch {
      crm = null;
    }
    if (!crm) return;
    void runInBackground(
      crm.sendWelcome(member, { password: rawPassword, trigger: 'signup' }).catch((err: any) => {
        this.logger.error(`Yeni üye karşılama e-postası gönderilemedi (${member?.email}): ${err?.message || err}`);
      }),
    );
  }
}

function membershipEndDate(value: string | null): Date {
  if (value) {
    const current = new Date(value);
    if (!Number.isNaN(current.getTime()) && current.getTime() > Date.now()) {
      return current;
    }
  }
  return new Date();
}

function joinNotes(existing: string | null, extra: string): string {
  return existing ? `${existing}\n${extra}` : extra;
}

/**
 * The sale part of a new-member request. Only an active membership sells something: a catalogue
 * package (`packageId`) or a custom one. `packagePrice` is the agreed price typed in the form (below
 * the list price = discount); `paidAmount` is what reached the till, the rest becomes debt.
 */
function openingSaleOf(dto: CreateMemberDto): OpeningSaleInput | null {
  if (dto.membershipStatus !== 'active') return null;
  const typedPrice = dto.packagePrice != null && Number.isFinite(Number(dto.packagePrice)) ? Number(dto.packagePrice) : null;
  if (!dto.packageId && !(typedPrice && typedPrice > 0)) return null;
  return {
    packageId: dto.packageId ?? null,
    salePrice: typedPrice,
    paidAmount: dto.paidAmount ?? null,
    paymentMethod: dto.paymentMethod,
    installmentCount: dto.debtInstallments,
    firstDueDate: dto.debtDueDate,
  };
}

export { CHANGES_OVERLAP_MS, MAX_CHANGES } from '../shared/changes';

/** Cursor of the id-ordered member list (`{ after: <document id> }`); null for any other cursor. */
export function decodeMemberCursor(cursor?: string): string | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { after?: unknown };
    return typeof parsed?.after === 'string' && parsed.after ? parsed.after : null;
  } catch {
    return null;
  }
}

export function encodeMemberCursor(afterId: string): string {
  return Buffer.from(JSON.stringify({ after: afterId }), 'utf8').toString('base64url');
}
