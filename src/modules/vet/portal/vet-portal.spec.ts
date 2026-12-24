import { ExecutionContext } from '@nestjs/common';
import { FakeFirestore } from '../../../shared/testing/fake-firestore';
import { TenantContext, TenantStore } from '../../../shared/tenancy/tenant.context';
import { IdentityRepository } from '../../identity/identity.repository';
import { AppointmentsRepository } from '../appointments/appointments.repository';
import { AppointmentsService } from '../appointments/appointments.service';
import { BranchesRepository } from '../branches/branches.repository';
import { ClinicParametersRepository } from '../clinic/parameters/clinic-parameters.repository';
import { CustomerPortalAccountsService } from '../customers/customer-portal-accounts.service';
import { CustomersRepository } from '../customers/customers.repository';
import { PatientsRepository } from '../patients/patients.repository';
import { AppointmentRequestsService } from './appointment-requests.service';
import { PetOwnerGuard } from './pet-owner.guard';
import { VetNotificationsService } from './vet-notifications.service';
import { VetPortalService } from './vet-portal.service';
import { VetRemindersService } from './vet-reminders.service';

const NOW = new Date('2027-01-14T07:00:00.000Z'); // 10:00 in Türkiye
const T = 'tenants/clinic-a';
const base = { deletedAt: null, createdAt: '2027-01-01T00:00:00.000Z', updatedAt: '2027-01-01T00:00:00.000Z', createdBy: 'vet', updatedBy: 'vet' };

const staff: TenantStore = { tenantId: 'clinic-a', userId: 'vet', role: 'owner', modules: ['vet'], email: 'vet@clinic.test' };
const petOwner = (userId: string, vetCustomerId: string): TenantStore => ({
  tenantId: 'clinic-a',
  userId,
  role: 'user',
  modules: [],
  email: 'owner@x.test',
  accountType: 'pet_owner',
  vetCustomerId,
  permissions: {},
});

function setup() {
  const db = new FakeFirestore();
  const tenant = new TenantContext();
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  let n = 0;
  const auth = {
    createUser: jest.fn(async () => ({ uid: `owner-${++n}` })),
    updateUser: jest.fn().mockResolvedValue(undefined),
    deleteUser: jest.fn().mockResolvedValue(undefined),
    setCustomUserClaims: jest.fn().mockResolvedValue(undefined),
    revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
    generatePasswordResetLink: jest.fn(async () => 'https://reset.test'),
  };
  const messaging = {
    sendEachForMulticast: jest.fn(async (message: { tokens: string[] }) => ({
      responses: message.tokens.map(() => ({ success: true })),
    })),
  };
  const firebase = { db, auth, messaging } as never;
  const mail = { sendVetPortalInvite: jest.fn().mockResolvedValue(true) };
  const tenants = { getById: jest.fn().mockResolvedValue({ name: 'Pati Klinik', logoUrl: null }) };
  const users = new IdentityRepository(firebase, tenant);
  const customers = new CustomersRepository(firebase, tenant, audit as never);
  const patients = new PatientsRepository(firebase, tenant, audit as never);
  const appointmentsRepo = new AppointmentsRepository(firebase, tenant, audit as never);
  const appointments = new AppointmentsService(appointmentsRepo, customers, patients, {} as never, {} as never);
  const parameters = new ClinicParametersRepository(firebase, tenant, audit as never);
  const accounts = new CustomerPortalAccountsService(firebase, tenant, users, tenants as never, mail as never, customers);
  const notifications = new VetNotificationsService(firebase, tenant);
  const requests = new AppointmentRequestsService(firebase, tenant, appointments, customers, parameters, notifications);
  const portal = new VetPortalService(
    firebase, tenant, tenants as never, new BranchesRepository(firebase, tenant), customers, accounts, patients, appointmentsRepo, requests, notifications,
  );
  const reminders = new VetRemindersService(firebase, tenant, parameters, customers, patients, notifications);

  const seed = (path: string, data: Record<string, unknown>) =>
    db.docs.set(`${T}/${path}`, { ...base, id: path.split('/')[1], ...data });
  for (const [id, firstName, uid] of [['c1', 'Elif', 'u1'], ['c2', 'Can', 'u2']]) {
    seed(`customers/${id}`, {
      firstName, lastName: 'Kaya', phone: '0555 111 22 33', email: `${id}@x.test`, address: null, note: 'gizli not', discountRate: 10,
      isArchive: false, portalAccess: true, portalStatus: 'active', portalUid: uid, lastMobileLoginAt: null,
    });
  }
  seed('patients/p1', { customerId: 'c1', name: 'Pamuk', animalType: 'cat', active: true, note: 'gizli not' });
  seed('patients/p2', { customerId: 'c2', name: 'Karabaş', animalType: 'dog', active: true });
  return { db, tenant, auth, mail, messaging, customers, accounts, requests, notifications, portal, reminders, seed };
}

const rows = (db: FakeFirestore, collection: string) =>
  [...db.docs].filter(([path]) => path.startsWith(`${T}/${collection}/`)).map(([, data]) => data);
const flush = async () => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
};

describe('OdivonVet owner app', () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] }));
  afterEach(() => jest.useRealTimers());

  describe('accounts', () => {
    it('opens an account bound to the customer, without staff access or a stored password', async () => {
      const { db, tenant, auth, mail, customers, accounts } = setup();
      await tenant.run(staff, async () => {
        const { customer } = { customer: await customers.create({ firstName: 'Ada', lastName: 'Er', phone: '0532 000 11 22', email: 'Ada@x.test' }) };
        const result = await accounts.open(customer, {});
        expect(result).toMatchObject({ emailSent: true, setPasswordLink: 'https://reset.test', portal: { portalStatus: 'invited', portalUid: 'owner-1' } });
        expect(db.docs.get('users/owner-1')).toMatchObject({
          accountType: 'pet_owner', vetCustomerId: customer.id, tenantId: 'clinic-a', role: 'user', modules: [], roleIds: [], status: 'active',
        });
        expect(auth.setCustomUserClaims).toHaveBeenCalledWith('owner-1', expect.objectContaining({ accountType: 'pet_owner', customerId: customer.id }));
        expect(mail.sendVetPortalInvite).toHaveBeenCalledWith(expect.objectContaining({ to: 'ada@x.test', clinicName: 'Pati Klinik' }));

        await customers.update(customer.id, { firstName: 'Adaa', password: 'gizli123' } as never);
        expect(db.docs.get(`${T}/customers/${customer.id}`)).not.toHaveProperty('password');
      });
    });

    it('never returns a password that an older version stored', async () => {
      const { db, tenant, customers } = setup();
      const path = `${T}/customers/c1`;
      db.docs.set(path, { ...db.docs.get(path), password: 'eski123' });
      await tenant.run(staff, async () => {
        expect(await customers.findById('c1')).not.toHaveProperty('password');
        expect((await customers.findByIds(['c1'])).get('c1')).not.toHaveProperty('password');
      });
    });

    it('does not take over an account of someone else', async () => {
      const { tenant, auth, customers, accounts } = setup();
      auth.updateUser.mockRejectedValue({ errorInfo: { code: 'auth/email-already-exists' } });
      await tenant.run(staff, async () => {
        const customer = await customers.getByIdOrThrow('c1');
        await expect(accounts.open(customer, {})).rejects.toMatchObject({ code: 'VET_PORTAL_CONFLICT' });
      });
    });

    it('removes the user again when the profile cannot be saved', async () => {
      const { tenant, auth, customers, accounts } = setup();
      auth.setCustomUserClaims.mockRejectedValue(new Error('down'));
      await tenant.run(staff, async () => {
        const customer = { ...(await customers.getByIdOrThrow('c1')), portalUid: null };
        await expect(accounts.open(customer, {})).rejects.toThrow('down');
      });
      expect(auth.deleteUser).toHaveBeenCalledWith('owner-1');
    });

    it('closing stops sign-in, sessions, pushes and the owner routes', async () => {
      const { db, tenant, auth, customers, accounts, notifications, portal } = setup();
      await tenant.run(petOwner('u1', 'c1'), () => notifications.registerDevice({ token: 'tok', platform: 'ios' }));
      await tenant.run(staff, async () => accounts.close(await customers.getByIdOrThrow('c1')));
      expect(auth.updateUser).toHaveBeenCalledWith('u1', { disabled: true });
      expect(auth.revokeRefreshTokens).toHaveBeenCalledWith('u1');
      expect(rows(db, 'vetPushDevices')).toHaveLength(0);
      await expect(tenant.run(petOwner('u1', 'c1'), () => portal.me())).rejects.toMatchObject({ code: 'VET_PORTAL_FORBIDDEN' });
    });

    it('deleting the account keeps the clinic records', async () => {
      const { db, tenant, auth, portal } = setup();
      db.docs.set('users/u1', { uid: 'u1' });
      await tenant.run(petOwner('u1', 'c1'), () => portal.deleteAccount());
      expect(auth.deleteUser).toHaveBeenCalledWith('u1');
      expect(db.docs.has('users/u1')).toBe(false);
      expect(db.docs.get(`${T}/patients/p1`)).toMatchObject({ name: 'Pamuk', deletedAt: null });
      expect(db.docs.get(`${T}/customers/c1`)).toMatchObject({ portalAccess: false, portalUid: null });
    });
  });

  it('keeps clinic staff out of the owner routes', () => {
    const tenant = new TenantContext();
    const context = (user: TenantStore) =>
      ({ switchToHttp: () => ({ getRequest: () => ({ currentUser: user }) }) }) as unknown as ExecutionContext;
    const guard = new PetOwnerGuard(tenant);
    tenant.run(staff, () => expect(() => guard.canActivate(context(staff))).toThrow());
    const owner = petOwner('u1', 'c1');
    tenant.run(owner, () => expect(guard.canActivate(context(owner))).toBe(true));
  });

  describe('records', () => {
    it('shows only the own pets, without clinic notes', async () => {
      const { tenant, portal } = setup();
      await tenant.run(petOwner('u1', 'c1'), async () => {
        const pets = await portal.listPets();
        expect(pets.map((pet) => pet.name)).toEqual(['Pamuk']);
        expect(JSON.stringify([pets, await portal.me(), await portal.pet('p1')])).not.toContain('gizli not');
        await expect(portal.pet('p2')).rejects.toMatchObject({ code: 'PATIENT_NOT_FOUND' });
      });
    });

    it('hides draft examinations and those of a previous owner', async () => {
      const { tenant, portal, seed } = setup();
      const exam = { patientId: 'p1', customerId: 'c1', date: '2027-01-02', complaint: 'Öksürük', treatment: 'İlaç', status: 'completed' };
      seed('examinations/e1', exam);
      seed('examinations/e2', { ...exam, status: 'draft' });
      seed('examinations/e3', { ...exam, customerId: 'c9' });
      const pet = await tenant.run(petOwner('u1', 'c1'), () => portal.pet('p1'));
      expect(pet.examinations.map((item) => item.id)).toEqual(['e1']);
    });
  });

  describe('appointments', () => {
    const beginAt = '2027-01-15T07:00:00.000Z';

    it('turns an approved request into an appointment and tells the owner', async () => {
      const { db, tenant, portal, requests, notifications, messaging } = setup();
      await tenant.run(staff, () => notifications.registerDevice({ token: 'staff-phone', platform: 'android' }));
      await tenant.run(petOwner('u1', 'c1'), () => notifications.registerDevice({ token: 'owner-phone', platform: 'ios' }));
      const request = await tenant.run(petOwner('u1', 'c1'), () => portal.requestAppointment({ patientId: 'p1', beginAt }));
      await flush();
      expect(messaging.sendEachForMulticast).toHaveBeenLastCalledWith(expect.objectContaining({ tokens: ['staff-phone'] }));
      expect(rows(db, 'appointments')).toHaveLength(0);

      // The time is held while the clinic decides.
      await expect(
        tenant.run(petOwner('u2', 'c2'), () => portal.requestAppointment({ patientId: 'p2', beginAt })),
      ).rejects.toMatchObject({ code: 'VET_PORTAL_CONFLICT' });

      await tenant.run(staff, async () => {
        await requests.approve(request.id, { doctorId: 'd1', type: 'checkup' });
        await expect(requests.approve(request.id, { doctorId: 'd1', type: 'checkup' })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
      });
      await flush();
      expect(rows(db, 'appointments')).toEqual([expect.objectContaining({ customerId: 'c1', patientId: 'p1', beginAt, status: 'scheduled' })]);
      expect(messaging.sendEachForMulticast).toHaveBeenLastCalledWith(expect.objectContaining({ tokens: ['owner-phone'] }));
      const mine = await tenant.run(petOwner('u1', 'c1'), () => portal.listAppointments());
      expect(mine).toMatchObject({ appointments: [{ patientName: 'Pamuk' }], requests: [] });
    });

    it('leaves the request open when the appointment cannot be created', async () => {
      const { db, tenant, portal, requests } = setup();
      const request = await tenant.run(petOwner('u1', 'c1'), () => portal.requestAppointment({ patientId: 'p1', beginAt }));
      db.docs.set(`${T}/patients/p1`, { ...db.docs.get(`${T}/patients/p1`), deletedAt: 'x' });
      await tenant.run(staff, async () => {
        await expect(requests.approve(request.id, { doctorId: 'd1', type: 'checkup' })).rejects.toMatchObject({ code: 'APPOINTMENT_INVALID' });
        expect(await requests.list('pending')).toHaveLength(1);
      });
    });

    it('refuses another owner’s pet, request and appointment', async () => {
      const { tenant, portal, seed } = setup();
      const request = await tenant.run(petOwner('u1', 'c1'), () => portal.requestAppointment({ patientId: 'p1', beginAt }));
      seed('appointments/a1', { customerId: 'c1', patientId: 'p1', beginAt, endAt: beginAt, status: 'scheduled', reservationSlotIds: [] });
      await tenant.run(petOwner('u2', 'c2'), async () => {
        await expect(portal.requestAppointment({ patientId: 'p1', beginAt })).rejects.toMatchObject({ code: 'PATIENT_NOT_FOUND' });
        await expect(portal.cancelRequest(request.id)).rejects.toMatchObject({ code: 'VET_APPOINTMENT_REQUEST_NOT_FOUND' });
        await expect(portal.cancelAppointment('a1')).rejects.toMatchObject({ code: 'APPOINTMENT_NOT_FOUND' });
      });
      await tenant.run(petOwner('u1', 'c1'), async () => {
        expect(await portal.cancelRequest(request.id)).toMatchObject({ status: 'cancelled' });
        expect(await portal.cancelAppointment('a1')).toMatchObject({ status: 'cancelled' });
      });
    });

    it('limits open requests', async () => {
      const { tenant, portal } = setup();
      await tenant.run(petOwner('u1', 'c1'), async () => {
        for (let hour = 7; hour < 12; hour += 1) {
          await portal.requestAppointment({ patientId: 'p1', beginAt: `2027-01-15T${String(hour).padStart(2, '0')}:00:00.000Z` });
        }
        await expect(portal.requestAppointment({ patientId: 'p1', beginAt: '2027-01-15T13:00:00.000Z' })).rejects.toMatchObject({ code: 'VET_PORTAL_INVALID' });
      });
    });
  });

  describe('notifications', () => {
    it('reminds once about an appointment and a vaccine, and never the wrong owner', async () => {
      const { tenant, seed, reminders, notifications } = setup();
      seed('appointments/a1', { customerId: 'c1', patientId: 'p1', beginAt: '2027-01-15T06:00:00.000Z', endAt: '2027-01-15T06:20:00.000Z', status: 'scheduled' });
      seed('appointments/a2', { customerId: 'c1', patientId: 'p1', beginAt: '2027-01-15T06:30:00.000Z', endAt: '2027-01-15T06:50:00.000Z', status: 'cancelled' });
      seed('vaccineSchedules/v1', { customerId: 'c1', patientId: 'p1', vaccineName: 'Kuduz', dueAt: '2027-01-17T09:00:00.000Z', done: false });
      await tenant.run(staff, async () => {
        expect(await reminders.runForTenant()).toBe(2);
        expect(await reminders.runForTenant()).toBe(0);
        const inbox = await notifications.inbox('c1');
        expect(inbox.unread).toBe(2);
        expect(inbox.items.map((item) => item.type).sort()).toEqual(['appointment_reminder', 'vaccine_reminder']);
        expect((await notifications.inbox('c2')).items).toHaveLength(0);
        await expect(notifications.markRead('c2', inbox.items[0].id)).rejects.toMatchObject({ code: 'VET_PORTAL_INVALID' });
        await notifications.markAllRead('c1');
        expect((await notifications.inbox('c1')).unread).toBe(0);
      });
    });

    it('skips inactive pets', async () => {
      const { db, tenant, seed, reminders } = setup();
      db.docs.set(`${T}/patients/p1`, { ...db.docs.get(`${T}/patients/p1`), active: false });
      seed('vaccineSchedules/v1', { customerId: 'c1', patientId: 'p1', vaccineName: 'Kuduz', dueAt: '2027-01-14T09:00:00.000Z', done: false });
      expect(await tenant.run(staff, () => reminders.runForTenant())).toBe(0);
    });
  });
});
