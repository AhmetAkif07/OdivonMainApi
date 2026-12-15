import { Injectable } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { ROOT_COLLECTION } from '../../shared/firebase/firestore-path';
import { DEFAULT_PARTNER_SETTINGS, PARTNER_SETTINGS_DOC, PartnerProgramSettings } from './partner.types';

type SettingsPatch = Partial<Omit<PartnerProgramSettings, 'updatedAt' | 'updatedBy'>>;

/** Program rules: code defaults, overridden from the management panel (platformSettings/partnerProgram). */
@Injectable()
export class PartnerProgramService {
  constructor(private readonly firebase: FirebaseService) {}

  private ref() {
    return this.firebase.db.collection(ROOT_COLLECTION.platformSettings).doc(PARTNER_SETTINGS_DOC);
  }

  async settings(): Promise<PartnerProgramSettings> {
    const stored = ((await this.ref().get()).data() ?? {}) as Partial<PartnerProgramSettings>;
    return { ...DEFAULT_PARTNER_SETTINGS, ...stored };
  }

  async update(patch: SettingsPatch, by: string): Promise<{ before: PartnerProgramSettings; after: PartnerProgramSettings }> {
    if (patch.rate !== undefined && (patch.rate <= 0 || patch.rate > 0.5)) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Pay oranı 0 ile 0,5 arasında olmalı.');
    }
    if (patch.vatRate !== undefined && (patch.vatRate < 0 || patch.vatRate > 0.5)) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'KDV oranı 0 ile 0,5 arasında olmalı.');
    }
    const before = await this.settings();
    const after: PartnerProgramSettings = { ...before, ...patch, updatedAt: new Date().toISOString(), updatedBy: by };
    await this.ref().set(after);
    return { before, after };
  }
}
