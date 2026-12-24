import { FakeFirestore } from '../../../shared/testing/fake-firestore';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { PlatformAuditService } from '../audit/platform-audit.service';
import { PlatformAdminUser } from '../platform-admin.guard';
import { PlatformUsersService } from './users.service';

const ADMIN = { uid: 'admin-1', email: 'admin@odivon.test' } as PlatformAdminUser;

function setup() {
  const db = new FakeFirestore();
  const auth = {
    updateUser: jest.fn(async () => ({})),
    getUser: jest.fn(async () => ({ customClaims: { tenantId: 't1', role: 'user', modules: ['vet'] } })),
    setCustomUserClaims: jest.fn(async () => undefined),
    revokeRefreshTokens: jest.fn(async () => undefined),
  };
  const audit = { record: jest.fn(async () => undefined) };
  const service = new PlatformUsersService(
    { db, auth } as unknown as FirebaseService,
    audit as unknown as PlatformAuditService,
    { createLink: jest.fn() } as never,
  );
  db.docs.set('users/u1', {
    uid: 'u1', tenantId: 't1', role: 'user', email: 'eski@x.com', displayName: 'Eski', phone: null, status: 'active',
  });
  db.docs.set('users/o1', { uid: 'o1', tenantId: 't1', role: 'owner', email: 'o@x.com', status: 'active' });
  return { db, auth, audit, service };
}

describe('PlatformUsersService.updateUser', () => {
  it('updates name, e-mail, phone and role on Auth and the profile', async () => {
    const { db, auth, audit, service } = setup();
    const res = await service.updateUser(
      'u1',
      { displayName: ' Yeni Ad ', email: 'Yeni@X.com ', phone: '0555 111 22 33', role: 'admin' },
      ADMIN,
    );

    expect(auth.updateUser).toHaveBeenCalledWith('u1', { email: 'yeni@x.com', displayName: 'Yeni Ad' });
    expect(auth.setCustomUserClaims).toHaveBeenCalledWith('u1', { tenantId: 't1', role: 'admin', modules: ['vet'] });
    expect(auth.revokeRefreshTokens).toHaveBeenCalledWith('u1');
    const doc = db.docs.get('users/u1') as Record<string, unknown>;
    expect(doc).toMatchObject({ displayName: 'Yeni Ad', email: 'yeni@x.com', phone: '0555 111 22 33', role: 'admin' });
    expect(res.user).toMatchObject({ email: 'yeni@x.com', role: 'admin' });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'USER_UPDATED', targetId: 'u1' }));
  });

  it('does not touch the profile when the new e-mail is taken', async () => {
    const { db, auth, service } = setup();
    auth.updateUser.mockRejectedValueOnce({ errorInfo: { code: 'auth/email-already-exists', message: 'x' } });
    await expect(service.updateUser('u1', { email: 'dolu@x.com' }, ADMIN)).rejects.toThrow(/başka bir hesapta/);
    expect((db.docs.get('users/u1') as Record<string, unknown>).email).toBe('eski@x.com');
  });

  it("refuses to change the owner's role", async () => {
    const { service } = setup();
    await expect(service.updateUser('o1', { role: 'admin' }, ADMIN)).rejects.toThrow(/owner/);
  });

  it('clears the phone with an empty string and skips Auth when nothing identity-related changed', async () => {
    const { db, auth, service } = setup();
    db.docs.set('users/u1', { ...(db.docs.get('users/u1') as object), phone: '123' });
    await service.updateUser('u1', { phone: '  ', email: 'ESKI@x.com' }, ADMIN);
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect((db.docs.get('users/u1') as Record<string, unknown>).phone).toBeNull();
  });
});
