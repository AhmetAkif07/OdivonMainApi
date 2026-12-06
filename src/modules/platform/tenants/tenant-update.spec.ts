import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { FakeFirestore } from '../../../shared/testing/fake-firestore';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { MailService } from '../../../shared/mail/mail.service';
import { PlatformAuditService } from '../audit/platform-audit.service';
import { PlatformAdminUser } from '../platform-admin.guard';
import { UpdateTenantDto } from './dto';
import { PlatformTenantsService } from './tenants.service';

const ADMIN = { uid: 'admin-1', email: 'admin@odivon.test' } as PlatformAdminUser;

function setup() {
  const db = new FakeFirestore();
  const claims: Record<string, Record<string, unknown> | undefined> = {
    u1: { tenantId: 't1', role: 'owner', modules: ['hair', 'beauty'] },
    u2: { tenantId: 't1', role: 'user' },
  };
  const auth = {
    getUser: jest.fn(async (uid: string) => ({ uid, customClaims: claims[uid] })),
    setCustomUserClaims: jest.fn(async (uid: string, c: Record<string, unknown>) => {
      claims[uid] = c;
    }),
  };
  const audit = { record: jest.fn(async () => undefined) };
  const service = new PlatformTenantsService(
    { db, auth } as unknown as FirebaseService,
    audit as unknown as PlatformAuditService,
    {} as MailService,
  );
  db.docs.set('tenants/t1', { name: 'Hair Lounge', modules: ['hair', 'beauty'], status: 'active' });
  db.docs.set('users/u1', { tenantId: 't1', modules: ['hair', 'beauty'] });
  db.docs.set('users/u2', { tenantId: 't1', modules: ['hair', 'beauty'] });
  db.docs.set('users/other', { tenantId: 't2', modules: ['beauty'] });
  return { db, service, auth, audit, claims };
}

describe('PlatformTenantsService.update (categories)', () => {
  it('sets the tenant modules and syncs user profiles and module claims', async () => {
    const { db, service, audit, claims } = setup();

    const res = await service.update('t1', { modules: ['hair'] }, ADMIN);

    expect(res).toEqual({ success: true, modules: ['hair'], syncedUsers: 2 });
    expect(db.docs.get('tenants/t1')?.modules).toEqual(['hair']);
    expect(db.docs.get('users/u1')?.modules).toEqual(['hair']);
    expect(db.docs.get('users/u2')?.modules).toEqual(['hair']);
    expect(db.docs.get('users/other')?.modules).toEqual(['beauty']);
    expect(claims.u1).toEqual({ tenantId: 't1', role: 'owner', modules: ['hair'] });
    expect(claims.u2).toEqual({ tenantId: 't1', role: 'user' }); // no module claim → left alone
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'TENANT_UPDATED', before: expect.objectContaining({ modules: ['hair', 'beauty'] }) }),
    );
  });

  it('does not touch users when the module list is unchanged', async () => {
    const { db, service, auth } = setup();
    const res = await service.update('t1', { name: 'Yeni Ad', modules: ['beauty', 'hair'] }, ADMIN);
    expect(res.syncedUsers).toBe(0);
    expect(db.docs.get('tenants/t1')?.name).toBe('Yeni Ad');
    expect(auth.getUser).not.toHaveBeenCalled();
  });

  it('rejects an empty or unknown module list', () => {
    const errs = (body: unknown) => validateSync(plainToInstance(UpdateTenantDto, body));
    expect(errs({ modules: [] })).not.toHaveLength(0);
    expect(errs({ modules: ['kuafor'] })).not.toHaveLength(0);
    expect(errs({ modules: ['hair', 'hair'] })).not.toHaveLength(0);
    expect(errs({ modules: ['hair'] })).toHaveLength(0);
  });
});
