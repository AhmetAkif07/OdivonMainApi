import { queriesFromList } from '../../../shared/testing/store-mock-queries';
import { GymMobileService, daysRemaining } from './mobile.service';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { computeBmi, computeStreak } from './mobile.stats';

describe('GymMobileService', () => {
  const store = {
    userId: jest.fn().mockReturnValue('u1'),
    tenantId: jest.fn().mockReturnValue('t1'),
    list: jest.fn(),
    listBy: jest.fn(),
    listFrom: jest.fn(),
    listRecentBy: jest.fn(),
    memberAccessLogs: jest.fn(),
    memberNotifications: jest.fn(),
    createNotification: jest.fn(),
    create: jest.fn(),
    getOrThrow: jest.fn(),
    update: jest.fn(),
    collection: jest.fn(),
    save: jest.fn(),
    softDelete: jest.fn(),
  };
  const members = {
    getByIdOrThrow: jest.fn(),
    save: jest.fn(),
  };
  const packages = { list: jest.fn() };
  const staff = { getByIdOrThrow: jest.fn() };
  const presence = { get: jest.fn(), save: jest.fn() };
  const push = { notifyMember: jest.fn(), notifyStaff: jest.fn(), registerDevice: jest.fn(), unregisterDevice: jest.fn() };
  let service: GymMobileService;

  const member = {
    uid: 'u1',
    displayName: 'Ahmet Akif',
    photoURL: null,
    email: 'ahmet@example.com',
    phone: null,
    gender: 'male',
    birthDate: null,
    language: 'tr',
    branchName: null,
    trainerId: null,
    trainerName: 'Trainer',
    emergencyContactName: null,
    emergencyContactPhone: null,
    emergencyContactRelation: null,
    memberNumber: '10001',
    membershipStatus: 'active',
    membershipStartsAt: '2026-09-01T00:00:00.000Z',
    membershipEndsAt: new Date(Date.now() + 23 * 86400000).toISOString(),
    packageLabel: '12 Aylık',
    packagePrice: 18000,
    notes: null,
  };

  beforeEach(() => {
    jest.resetAllMocks();
    store.userId.mockReturnValue('u1');
    store.tenantId.mockReturnValue('t1');
    members.getByIdOrThrow.mockResolvedValue(member);
    packages.list.mockResolvedValue([
      {
        name: '12 Aylık',
        features: ['Sauna'],
        maxFreeze: 14,
        sessionCount: 20,
        isUnlimitedSessions: false,
        checkInStartTime: '06:00',
        checkInEndTime: '23:00',
        allowedDays: [1, 2, 3, 4, 5],
      },
    ]);
    store.list.mockResolvedValue([]);
    const queries = queriesFromList((name) => store.list(name));
    store.listBy.mockImplementation(queriesFromList((name) => store.list(name)).listBy);
    store.listFrom.mockImplementation(queries.listFrom);
    store.listRecentBy.mockResolvedValue([]);
    store.memberAccessLogs.mockResolvedValue([]);
    store.memberNotifications.mockResolvedValue([]);
    presence.get.mockResolvedValue(null);
    presence.save.mockResolvedValue(undefined);
    store.create.mockImplementation(async (_name: string, fields: object) => ({
      id: 'new',
      createdAt: new Date().toISOString(),
      ...fields,
    }));
    store.save.mockImplementation(async (_name: string, item: object) => item);
    staff.getByIdOrThrow.mockRejectedValue(new Error('missing'));
    service = new GymMobileService(
      store as never,
      members as never,
      packages as never,
      staff as never,
      { syncMemberSafely: jest.fn() } as never,
      presence as never,
      push as never,
    );
  });

  it('builds a self-scoped home payload', async () => {
    store.list.mockImplementation(async (name: string) => {
      if (name === 'gymWorkoutPlans') {
        return [{ id: 'p1', userId: 'u1', status: 'active', title: 'Göğüs & Triceps', trainerName: 'Ahmet' }];
      }
      if (name === 'gymPtAppointments') {
        return [
          {
            id: 'a1',
            userId: 'u1',
            status: 'booked',
            appointmentTime: new Date(Date.now() + 3600000).toISOString(),
            trainerName: 'Ahmet Yılmaz',
            type: 'PT',
          },
        ];
      }
      if (name === 'gymMeasurements') {
        return [{ id: 'm1', userId: 'u1', weight: 82.4, date: '2026-09-20T00:00:00.000Z', createdAt: '2026-09-20' }];
      }
      if (name === 'gymAccessLogs') {
        return [];
      }
      if (name === 'gymCampaigns') {
        return [{ id: 'c1', status: 'active', channels: ['in_app'], title: 'Yeni sauna saatleri', description: '' }];
      }
      return [];
    });

    const home = await service.home();
    expect(home.member.firstName).toBe('Ahmet');
    expect(home.todayWorkout?.title).toBe('Göğüs & Triceps');
    expect(home.nextAppointment?.trainerName).toBe('Ahmet Yılmaz');
    expect(home.lastMeasurement?.weightKg).toBe(82.4);
    expect(home.announcements[0].title).toBe('Yeni sauna saatleri');
  });

  it('does not leak another member workout', async () => {
    store.getOrThrow.mockResolvedValue({ id: 'p2', userId: 'other', title: 'Secret' });
    await expect(service.getWorkout('p2')).rejects.toMatchObject({ code: ErrorCode.GYM_WORKOUT_NOT_FOUND });
  });

  it('returns previous set for an exercise', async () => {
    store.getOrThrow.mockResolvedValue({
      id: 'p1',
      userId: 'u1',
      title: 'Göğüs',
      status: 'active',
      exercises: [{ name: 'Bench Press', sets: 4, reps: 10, weight: 60 }],
    });
    store.list.mockResolvedValue([
      {
        id: 'log1',
        userId: 'u1',
        exerciseName: 'Bench Press',
        performedAt: '2026-09-01T10:00:00.000Z',
        createdAt: '2026-09-01T10:00:00.000Z',
        sets: [
          { setIndex: 1, kg: 50, reps: 10, completed: true },
          { setIndex: 4, kg: 65, reps: 8, completed: true },
        ],
      },
      {
        id: 'log0',
        userId: 'u1',
        exerciseName: 'Bench Press',
        performedAt: '2026-08-20T10:00:00.000Z',
        createdAt: '2026-08-20T10:00:00.000Z',
        sets: [{ setIndex: 1, kg: 70, reps: 6, completed: true }],
      },
    ]);
    const workout = await service.getWorkout('p1');
    expect(workout.exercises[0].previous).toEqual({
      kg: 70,
      reps: 6,
      at: '2026-08-20T10:00:00.000Z',
    });
  });

  it('blocks cancelling someone else appointment', async () => {
    store.getOrThrow.mockResolvedValue({ id: 'a2', userId: 'other', status: 'booked' });
    await expect(service.cancelAppointment('a2', {})).rejects.toMatchObject({
      code: ErrorCode.GYM_PT_NOT_FOUND,
    });
  });

  it('computes remaining membership days', () => {
    expect(daysRemaining(null)).toBeNull();
    expect(daysRemaining(new Date(Date.now() + 2.2 * 86400000).toISOString())).toBeGreaterThanOrEqual(2);
  });

  it('computes bmi from weight and height', () => {
    expect(computeBmi(80, 180)).toBe(24.7);
    expect(computeBmi(null, 180)).toBeNull();
    expect(computeBmi(80, 0)).toBeNull();
  });

  it('computes consecutive day streak in utc', () => {
    const now = new Date(Date.UTC(2026, 8, 27, 12, 0, 0));
    expect(
      computeStreak(['2026-09-27T08:00:00.000Z', '2026-09-26T08:00:00.000Z', '2026-09-25T08:00:00.000Z'], now),
    ).toBe(3);
    expect(computeStreak(['2026-09-20T08:00:00.000Z'], now)).toBe(0);
  });

  it('does not delete another member progress photo', async () => {
    store.getOrThrow.mockResolvedValue({ id: 'ph1', userId: 'other', storagePath: 'x' });
    await expect(service.deleteProgressPhoto('ph1')).rejects.toMatchObject({
      code: ErrorCode.GYM_PHOTO_NOT_FOUND,
    });
    expect(store.softDelete).not.toHaveBeenCalled();
  });

  describe('renewMembership', () => {
    const pkg = { id: 'p1', name: '3 Aylık', price: 3000, durationDays: 90, status: 'active', isHidden: false };

    it('pays from the wallet and extends the membership from its current end', async () => {
      members.getByIdOrThrow.mockResolvedValue({ ...member, walletBalance: 5000 });
      packages.list.mockResolvedValue([pkg]);
      members.save.mockImplementation(async (value: object) => value);
      await service.renewMembership({ packageId: 'p1' });
      const saved = members.save.mock.calls[0][0];
      expect(saved.walletBalance).toBe(2000);
      expect(saved.packageLabel).toBe('3 Aylık');
      const days = (Date.parse(saved.membershipEndsAt) - Date.parse(member.membershipEndsAt)) / 86400000;
      expect(Math.round(days)).toBe(90);
      expect(store.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: 'debit', amount: 3000, paymentMethod: 'wallet' }));
    });

    it('refuses when the wallet does not cover the price', async () => {
      members.getByIdOrThrow.mockResolvedValue({ ...member, walletBalance: 100 });
      packages.list.mockResolvedValue([pkg]);
      await expect(service.renewMembership({ packageId: 'p1' })).rejects.toMatchObject({ code: ErrorCode.GYM_WALLET_INSUFFICIENT });
      expect(members.save).not.toHaveBeenCalled();
    });

    it('sends the request of a member without a trainer to every trainer', async () => {
      const created = await service.createProgramRequest({ goal: 'Kuvvet', daysPerWeek: 3 });
      expect(created).toMatchObject({ trainerId: null, type: 'program', status: 'pending' });
      expect(push.notifyStaff).toHaveBeenCalledWith('t1', null, expect.objectContaining({ type: 'request_new' }));
    });

    it('sends a floor-help call to every trainer, even with an assigned one', async () => {
      members.getByIdOrThrow.mockResolvedValue({ ...member, trainerId: 'st1', trainerName: 'Ali' });
      await service.createRequest({ type: 'floor_help', exerciseName: 'Bench Press' });
      expect(push.notifyStaff).toHaveBeenCalledWith('t1', null, expect.objectContaining({ urgent: true, body: 'Bench Press' }));
    });

    it('allows one open request per kind, not one in total', async () => {
      store.listBy.mockResolvedValue([{ id: 'r1', userId: 'u1', status: 'pending', createdAt: new Date().toISOString() }]);
      await expect(service.createRequest({ type: 'measurement' })).resolves.toMatchObject({ type: 'measurement' });
      await expect(service.createRequest({ type: 'program', goal: 'Kuvvet', daysPerWeek: 3 })).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('lets the member cancel only their own open request', async () => {
      store.getOrThrow.mockResolvedValue({ id: 'r1', userId: 'other', status: 'pending' });
      await expect(service.cancelRequest('r1')).rejects.toMatchObject({ code: ErrorCode.GYM_WORKOUT_NOT_FOUND });
      store.getOrThrow.mockResolvedValue({ id: 'r1', userId: 'u1', status: 'fulfilled' });
      await expect(service.cancelRequest('r1')).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
    });

    it('refuses a second pending program request', async () => {
      members.getByIdOrThrow.mockResolvedValue({ ...member, trainerId: 't1', trainerName: 'Ali' });
      store.listBy.mockResolvedValue([{ userId: 'u1', status: 'pending' }]);
      await expect(service.createProgramRequest({ goal: 'Kuvvet', daysPerWeek: 4 })).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('creates a program request for the assigned trainer', async () => {
      members.getByIdOrThrow.mockResolvedValue({ ...member, trainerId: 't1', trainerName: 'Ali' });
      const created = await service.createProgramRequest({ goal: ' Kuvvet ', daysPerWeek: 4, notes: 'akşam' });
      expect(created).toMatchObject({
        goal: 'Kuvvet',
        trainerId: 't1',
        trainerName: 'Ali',
        status: 'pending',
        daysPerWeek: 4,
        userId: 'u1',
        notes: 'akşam',
      });
    });

    it.each([
      [{ ...pkg, status: 'inactive' }],
      [{ ...pkg, isHidden: true }],
    ])('refuses packages that are not on sale to members (%o)', async (unavailable) => {
      members.getByIdOrThrow.mockResolvedValue({ ...member, walletBalance: 5000 });
      packages.list.mockResolvedValue([unavailable]);
      await expect(service.renewMembership({ packageId: 'p1' })).rejects.toMatchObject({ code: ErrorCode.GYM_PACKAGE_NOT_FOUND });
      expect(members.save).not.toHaveBeenCalled();
    });
  });
});
