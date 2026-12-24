import { DrivingSchoolStaffService } from './driving-school-staff.service';

describe('DrivingSchoolStaffService', () => {
  const makeFixture = () => {
    const roles = new Map<string, Record<string, unknown>>();
    const profiles = new Map<string, Record<string, unknown>>();
    const firebase = {
      auth: {
        createUser: jest.fn(async ({ email, displayName }: { email: string; displayName: string }) => ({ uid: `uid-${email}`, email, displayName })),
        setCustomUserClaims: jest.fn(async () => undefined),
        updateUser: jest.fn(async () => undefined),
        revokeRefreshTokens: jest.fn(async () => undefined),
        deleteUser: jest.fn(async () => undefined),
      },
      db: {
        collection: (path: string) => ({
          doc: (id: string) => ({
            get: async () => ({ exists: roles.has(`${path}/${id}`), data: () => roles.get(`${path}/${id}`) }),
            set: async (data: Record<string, unknown>) => { roles.set(`${path}/${id}`, data); },
          }),
        }),
      },
    };
    const tenant = {
      getTenantId: () => 'tenant-mtsk',
      getUserId: () => 'owner-uid',
      getStore: () => ({ tenantId: 'tenant-mtsk', userId: 'owner-uid', email: 'owner@kurs.com', modules: ['drivingschool'] }),
    };
    const users = {
      listByCurrentTenant: jest.fn(async () => [...profiles.values()]),
      createProfile: jest.fn(async (p: Record<string, unknown>) => { profiles.set(p['uid'] as string, p); }),
      findByUid: jest.fn(async (uid: string) => profiles.get(uid) ?? null),
      updateProfile: jest.fn(async (uid: string, patch: Record<string, unknown>) => {
        profiles.set(uid, { ...(profiles.get(uid) ?? {}), ...patch });
      }),
      hardDelete: jest.fn(async (uid: string) => { profiles.delete(uid); }),
    };
    const tenants = { getById: jest.fn(async () => ({ id: 'tenant-mtsk', name: 'Başarı Sürücü Kursu' })) };
    const mail = { sendStaffInvite: jest.fn(async () => true) };

    const passwordLinks = { createLink: async (email: string, product: string) => `https://link.test/${product}?email=${email}` };
    const service = new DrivingSchoolStaffService(firebase as never, tenant as never, users as never, tenants as never, mail as never, passwordLinks as never);
    return { service, firebase, users, mail, roles, profiles };
  };

  it('invites staff, provisions tenant role template, claims and sends invite email', async () => {
    const { service, firebase, mail, roles } = makeFixture();
    const res = await service.invite({ displayName: 'Ayşe Yılmaz', email: 'AYSE@KURS.COM', role: 'course_admin' });

    expect(res.emailSent).toBe(true);
    expect(res.staff.email).toBe('ayse@kurs.com');
    expect(res.staff.roleKey).toBe('course_admin');
    expect(res.staff.roleLabel).toBe('Kurs Yöneticisi');
    expect(roles.has('tenants/tenant-mtsk/roles/course_admin')).toBe(true);
    expect(firebase.auth.setCustomUserClaims).toHaveBeenCalledWith('uid-ayse@kurs.com', {
      tenantId: 'tenant-mtsk',
      role: 'user',
      modules: ['drivingschool'],
    });
    expect(mail.sendStaffInvite).toHaveBeenCalledWith(
      expect.objectContaining({ module: 'drivingschool', to: 'ayse@kurs.com', tenantName: 'Başarı Sürücü Kursu', setPasswordLink: 'https://link.test/drivingschool?email=ayse@kurs.com' }),
    );
  });

  it('blocks modifying or deleting the owner account', async () => {
    const { service, profiles } = makeFixture();
    profiles.set('owner-uid', { uid: 'owner-uid', tenantId: 'tenant-mtsk', role: 'owner', email: 'owner@kurs.com' });
    await expect(service.update('owner-uid', { status: 'inactive' })).rejects.toThrow(/Kurum sahibinin/);
    await expect(service.remove('owner-uid')).rejects.toThrow(/Kurum sahibinin/);
  });

  it('updates role and disables staff account cleanly', async () => {
    const { service, firebase } = makeFixture();
    const invited = await service.invite({ displayName: 'Mehmet Kaya', email: 'mehmet@kurs.com', role: 'staff' });
    const updated = await service.update(invited.staff.uid, { role: 'instructor', status: 'inactive' });

    expect(updated.roleKey).toBe('instructor');
    expect(updated.status).toBe('inactive');
    expect(firebase.auth.updateUser).toHaveBeenCalledWith(invited.staff.uid, { disabled: true });
    expect(firebase.auth.revokeRefreshTokens).toHaveBeenCalledWith(invited.staff.uid);
  });
});
