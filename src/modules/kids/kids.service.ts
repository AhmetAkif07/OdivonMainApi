import { Injectable } from '@nestjs/common';
import {
  CompleteKidsOnboardingDto,
  CreateKidsRecordDto,
  KidsListQueryDto,
  UpdateKidsRecordDto,
  UpdateKidsSettingsDto,
} from './kids.dto';
import { KidsRepository } from './kids.repository';

@Injectable()
export class KidsService {
  constructor(private readonly records: KidsRepository) {}

  list(query: KidsListQueryDto) {
    return this.records.list(query);
  }
  get(id: string) {
    return this.records.get(id);
  }
  create(dto: CreateKidsRecordDto) {
    return this.records.create(dto);
  }
  update(id: string, dto: UpdateKidsRecordDto) {
    return this.records.update(id, dto);
  }
  archive(id: string) {
    return this.records.archive(id);
  }
  restore(id: string) {
    return this.records.restore(id);
  }
  dashboard() {
    return this.records.dashboard();
  }
  audit(id: string) {
    return this.records.audit(id);
  }
  allAudit(limit?: number) {
    return this.records.allAudit(limit);
  }
  entitlements() {
    return this.records.entitlements();
  }
  getSettings() {
    return this.records.getSettings();
  }
  updateSettings(dto: UpdateKidsSettingsDto) {
    return this.records.updateSettings(dto);
  }
  complianceReport() {
    return this.records.complianceReport();
  }
  completeOnboarding(dto: CompleteKidsOnboardingDto) {
    return this.records.completeOnboarding(dto);
  }
}
