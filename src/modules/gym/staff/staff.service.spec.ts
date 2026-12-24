import { TenantContext, TenantStore } from '../../../shared/tenancy/tenant.context';
import { AppException } from '../../../shared/errors/app.exception';
import { StaffService } from './staff.service';
import { GymStaff } from './staff.entity';

type Profile = { uid: string; tenantId: string; role: string; roleIds?: string[]; accountType?: string };

function setup(actor: Partial<TenantStore>, records: GymStaff[], profiles: Profile[], authByEmail: Record<string, string> = {}) {
  const tenantContext = new TenantContext();
  const updateUser = jest.fn().mockResolvedValue(undefined);
  const staffRepo = {
    getByIdOrThrow: jest.fn(async (id: string) => records.find((record) => record.id === id)),
    update: jest.fn(async (id: string, dto: object) => ({ ...records.find((record) => record.id === id), ...dto })),
    softDelete: jest.fn().mockResolvedValue(undefined),
  };
  const firebase = {
    auth: {
      updateUser,
      getUserByEmail: jest.fn(async (email: string) => (authByEmail[email] ? { uid: authByEmail[email] } : Promise.reject(new Error('none')))),
      setCustomUserClaims: jest.fn().mockResolvedValue(undefined),
    },
    db: {
      collection: jest.fn(() => ({ doc: jest.fn(() => ({ set: jest.fn() })) })),
      getAll: jest.fn(async () => [{ exists: true }, { exists: true }, { exists: true }]),
    },
  };
  const users = {
    findByUid: jest.fn(async (uid: string) => profiles.find((profile) => profile.uid === uid) ?? null),
    updateProfile: jest.fn().mockResolvedValue(undefined),
  };
  const service = new StaffService(staffRepo as never, firebase as never, users as never, tenantContext, {} as never, {} as never, {} as never);
  const store: TenantStore = { tenantId: 't1', userId: 'u-admin', role: 'admin', modules: ['gym'], email: 'admin@x.com', permissions: {}, ...actor };
  const run = <T>(fn: () => Promise<T>) => tenantContext.run(store, fn);
  return { service, run, staffRepo, updateUser };
}

const record = (id: string, role: GymStaff['role'], userId: string | null, email = `${id}@x.com`): GymStaff =>
  ({ id, role, userId, email, status: 'active', displayName: id } as unknown as GymStaff);

const records = [record('s-admin', 'admin', 'u-admin'), record('s-owner', 'owner', 'u-owner'), record('s-trainer', 'trainer', 'u-trainer')];
const profiles: Profile[] = [
  { uid: 'u-admin', tenantId: 't1', role: 'admin' },
  { uid: 'u-owner', tenantId: 't1', role: 'owner' },
  { uid: 'u-trainer', tenantId: 't1', role: 'user' },
];

describe('gym staff role rules', () => {
  it('stops a manager from making themselves owner or changing their own role', async () => {
    const { service, run, staffRepo } = setup({}, records, profiles);
    await expect(run(() => service.update('s-admin', { role: 'owner' }))).rejects.toBeInstanceOf(AppException);
    await expect(run(() => service.update('s-admin', { role: 'trainer' }))).rejects.toBeInstanceOf(AppException);
    expect(staffRepo.update).not.toHaveBeenCalled();
  });

  it('stops a manager from giving anyone the owner role or touching the owner', async () => {
    const { service, run } = setup({}, records, profiles);
    await expect(run(() => service.update('s-trainer', { role: 'owner' }))).rejects.toBeInstanceOf(AppException);
    await expect(run(() => service.update('s-owner', { title: 'x' }))).rejects.toBeInstanceOf(AppException);
    await expect(run(() => service.remove('s-owner'))).rejects.toBeInstanceOf(AppException);
  });

  it('protects an owner who sits in the staff list under another role', async () => {
    const { service, run } = setup({}, [record('s-x', 'trainer', 'u-owner')], profiles);
    await expect(run(() => service.update('s-x', { password: 'yeni-sifre' }))).rejects.toBeInstanceOf(AppException);
  });

  it('stops anyone from deactivating or deleting their own record, owner included', async () => {
    const { service, run } = setup({ role: 'owner', userId: 'u-owner' }, records, profiles);
    await expect(run(() => service.update('s-owner', { status: 'inactive' }))).rejects.toBeInstanceOf(AppException);
    await expect(run(() => service.update('s-owner', { role: 'admin' }))).rejects.toBeInstanceOf(AppException);
    await expect(run(() => service.remove('s-owner'))).rejects.toBeInstanceOf(AppException);
  });

  it('lets a manager edit their own details and other staff roles', async () => {
    const { service, run, staffRepo } = setup({}, records, profiles);
    await run(() => service.update('s-admin', { title: 'Kulüp müdürü', role: 'admin', status: 'active' }));
    await run(() => service.update('s-trainer', { role: 'receptionist' }));
    expect(staffRepo.update).toHaveBeenCalledTimes(2);
  });

  it('lets the owner promote someone else to owner', async () => {
    const { service, run, staffRepo } = setup({ role: 'owner', userId: 'u-owner' }, records, profiles);
    await run(() => service.update('s-trainer', { role: 'owner' }));
    expect(staffRepo.update).toHaveBeenCalled();
  });

  it('changes the password only on the linked account, never by the e-mail in the form', async () => {
    const { service, run, updateUser } = setup({}, records, profiles, { 'victim@x.com': 'u-victim' });
    await run(() => service.update('s-trainer', { email: 'victim@x.com', password: 'yeni-sifre' }));
    expect(updateUser).toHaveBeenCalledWith('u-trainer', { password: 'yeni-sifre' });
    expect(updateUser).not.toHaveBeenCalledWith('u-victim', expect.anything());
  });
});
