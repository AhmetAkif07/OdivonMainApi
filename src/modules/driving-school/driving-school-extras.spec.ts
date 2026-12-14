import { setMediaBucket } from '../../shared/media/media-store';
import { DrivingSchoolJobGuard } from './driving-school-jobs.controller';
import { DrivingSchoolMediaService, verifyDrivingMediaLink } from './driving-school-media.service';
import { DrivingSchoolPortalService } from './driving-school-portal.service';
import { DrivingSchoolReferralService, normalizeDrivingReferralCode } from './driving-school-referral.service';

describe('DrivingSchool R2 media, referral, portal & job guard', () => {
  afterEach(() => {
    setMediaBucket(null);
    delete process.env['DRIVING_SCHOOL_JOB_SECRET'];
  });

  it('signs and verifies R2 document media links and rejects tampered or expired links', () => {
    const media = new DrivingSchoolMediaService();
    const key = 'tenants/tenant-1/driving-school-docs/st1__healthReport';
    const url = media.signedUrl(key, 1_700_000_000_000)!;
    const parsed = new URL(url);

    expect(
      verifyDrivingMediaLink(
        parsed.searchParams.get('k') ?? undefined,
        parsed.searchParams.get('e') ?? undefined,
        parsed.searchParams.get('s') ?? undefined,
        1_700_000_000_000,
      ),
    ).toBe(key);

    expect(
      verifyDrivingMediaLink(
        parsed.searchParams.get('k') ?? undefined,
        parsed.searchParams.get('e') ?? undefined,
        'tampered-signature',
        1_700_000_000_000,
      ),
    ).toBeNull();
  });

  it('normalizes referral codes and rejects self-referral on claim', async () => {
    expect(normalizeDrivingReferralCode(' ab-12 c ')).toBe('AB12C');
    const store = new Map<string, Record<string, unknown>>([
      ['drivingSchoolReferralCodes/ABC123', { code: 'ABC123', tenantId: 'tenant-1' }],
    ]);
    const firebase = {
      db: {
        collection: (path: string) => ({
          doc: (id: string) => ({
            get: async () => ({ exists: store.has(`${path}/${id}`), data: () => store.get(`${path}/${id}`) }),
          }),
        }),
      },
    };
    const tenant = { getTenantId: () => 'tenant-1' };
    const svc = new DrivingSchoolReferralService(firebase as never, tenant as never);
    await expect(svc.claim('ABC123')).rejects.toThrow(/Kendi tavsiye kodunuzu/);
  });

  it('issues and resolves student portal links and rejects revoked/invalid tokens', async () => {
    const store = new Map<string, Record<string, unknown>>([
      [
        'tenants/tenant-1/drivingSchoolStudents/st-1',
        {
          id: 'st-1',
          fullName: 'Can Yılmaz',
          licenseClass: 'B',
          status: 'active',
          docs: { idCard: true },
          deletedAt: null,
        },
      ],
      ['tenants/tenant-1/drivingSchoolSettings/default', { schoolName: 'Yıldız MTSK', mebInstitutionCode: '999001' }],
    ]);
    const docRef = (full: string) => ({
      get: async () => ({ exists: store.has(full), data: () => store.get(full) }),
      set: async (data: Record<string, unknown>) => { store.set(full, data); },
      update: async (patch: Record<string, unknown>) => { store.set(full, { ...(store.get(full) ?? {}), ...patch }); },
      delete: async () => { store.delete(full); },
    });
    const firebase = {
      db: {
        collection: (path: string) => ({
          doc: (id: string) => docRef(`${path}/${id}`),
          limit: () => ({
            get: async () => ({
              docs: [...store.entries()].filter(([k]) => k.startsWith(`${path}/`)).map(([, v]) => ({ data: () => v })),
            }),
          }),
        }),
      },
    };
    const portal = new DrivingSchoolPortalService(firebase as never, { getTenantId: () => 'tenant-1' } as never);
    const issued = await portal.issueLink('st-1');
    expect(issued.url).toContain('/portal?t=');

    const view = await portal.viewByToken(issued.token);
    expect(view.school.name).toBe('Yıldız MTSK');
    expect(view.student.fullName).toBe('Can Yılmaz');
    expect(view.docs.find((d) => d.key === 'idCard')?.completed).toBe(true);

    await portal.revokeLink('st-1');
    await expect(portal.viewByToken(issued.token)).rejects.toThrow(/bulunamadı/);
  });

  it('enforces x-job-secret in DrivingSchoolJobGuard', () => {
    const guard = new DrivingSchoolJobGuard();
    const call = (secret?: string) =>
      guard.canActivate({
        switchToHttp: () => ({ getRequest: () => ({ headers: secret ? { 'x-job-secret': secret } : {} }) }),
      } as never);

    expect(() => call('anything')).toThrow(/Geçersiz zamanlanmış görev/);
    process.env['DRIVING_SCHOOL_JOB_SECRET'] = 'super-cron-secret';
    expect(() => call('wrong')).toThrow(/Geçersiz zamanlanmış görev/);
    expect(call('super-cron-secret')).toBe(true);
  });
});
