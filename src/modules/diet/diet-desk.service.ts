import { Injectable } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { CreateDietWaitlistDto, SaveDietBranchDto, UpdateDietBranchDto, UpdateDietWaitlistDto } from './diet-desk.dto';
import { DietBranch, DietCashCheck, DietWaitlistEntry } from './diet-desk.types';
import { DIET_COLLECTIONS as C } from './diet.constants';
import { DietRepository } from './diet.repository';

const CASH_CHECK_ID = 'cash-check';
const MAX_CASH_IGNORED = 2000;

function notFound(message: string): AppException {
  return new AppException(ErrorCode.DIET_RECORD_NOT_FOUND, message);
}

/** Front-desk tools: wait list, branches and the cash check. */
@Injectable()
export class DietDeskService {
  constructor(private readonly repo: DietRepository) {}

  // ---------- wait list ----------

  async waitlist() {
    const items = await this.repo.all<DietWaitlistEntry>(C.waitlist);
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async addWaitlist(dto: CreateDietWaitlistDto) {
    return this.repo.create<DietWaitlistEntry>(C.waitlist, {
      clientId: dto.clientId ?? null,
      name: dto.name.trim(),
      phone: dto.phone?.trim() ?? '',
      preferredDays: [...new Set(dto.preferredDays ?? [])].sort(),
      preferredTimes: dto.preferredTimes?.trim() ?? '',
      channel: dto.channel ?? 'clinic',
      note: dto.note?.trim() ?? '',
      status: dto.status ?? 'waiting',
    });
  }

  async updateWaitlist(id: string, dto: UpdateDietWaitlistDto) {
    const entry = await this.repo.find<DietWaitlistEntry>(C.waitlist, id);
    if (!entry) throw notFound('Bekleme listesi kaydı bulunamadı.');
    const next: DietWaitlistEntry = { ...entry, ...(dto as Partial<DietWaitlistEntry>) };
    if (dto.preferredDays) next.preferredDays = [...new Set(dto.preferredDays)].sort();
    return this.repo.save(C.waitlist, next);
  }

  async removeWaitlist(id: string) {
    const entry = await this.repo.find<DietWaitlistEntry>(C.waitlist, id);
    if (!entry) throw notFound('Bekleme listesi kaydı bulunamadı.');
    await this.repo.softDelete(C.waitlist, entry);
    return { id };
  }

  // ---------- branches ----------

  async branches() {
    const items = await this.repo.all<DietBranch>(C.branches);
    return items.sort((a, b) => a.name.localeCompare(b.name, 'tr'));
  }

  async createBranch(dto: SaveDietBranchDto) {
    return this.repo.create<DietBranch>(C.branches, {
      name: dto.name.trim(),
      address: dto.address?.trim() ?? '',
      phone: dto.phone?.trim() ?? '',
      active: dto.active ?? true,
    });
  }

  async updateBranch(id: string, dto: UpdateDietBranchDto) {
    const branch = await this.repo.find<DietBranch>(C.branches, id);
    if (!branch) throw notFound('Şube bulunamadı.');
    return this.repo.save(C.branches, { ...branch, ...(dto as Partial<DietBranch>) });
  }

  async removeBranch(id: string) {
    const branch = await this.repo.find<DietBranch>(C.branches, id);
    if (!branch) throw notFound('Şube bulunamadı.');
    await this.repo.softDelete(C.branches, branch);
    return { id };
  }

  // ---------- cash check ----------

  async cashCheck(): Promise<DietCashCheck> {
    const saved = await this.repo.readRaw<DietCashCheck>(C.site, CASH_CHECK_ID);
    return { ignored: saved?.ignored ?? [], updatedAt: saved?.updatedAt ?? '' };
  }

  async setCashIgnored(consultationId: string, ignored: boolean): Promise<DietCashCheck> {
    if (!/^[\w-]{1,80}$/.test(consultationId)) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Geçersiz görüşme kimliği.');
    }
    const current = await this.cashCheck();
    const set = new Set(current.ignored);
    if (ignored) set.add(consultationId);
    else set.delete(consultationId);
    const next: DietCashCheck = { ignored: [...set].slice(-MAX_CASH_IGNORED), updatedAt: new Date().toISOString() };
    await this.repo.writeRaw(C.site, CASH_CHECK_ID, { ...next });
    return next;
  }
}
