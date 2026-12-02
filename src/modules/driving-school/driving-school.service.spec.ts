import { DrivingSchoolService, lessonConflicts } from './driving-school.service';

const existing = { id: 'lesson-1', studentId: 'student-1', instructorId: 'instructor-1', vehicleId: 'vehicle-1', startsAt: '2026-10-17T09:00:00.000Z', endsAt: '2026-10-17T10:00:00.000Z', deletedAt: null };
describe('driving school lesson conflicts', () => {
  it('rejects overlapping use of the same instructor', () => { expect(lessonConflicts(existing, { id: 'lesson-2', studentId: 'student-2', instructorId: 'instructor-1', vehicleId: 'vehicle-2', startsAt: '2026-10-17T09:30:00.000Z', endsAt: '2026-10-17T10:30:00.000Z' })).toBe(true); });
  it('allows adjacent lessons and unrelated resources', () => { expect(lessonConflicts(existing, { id: 'lesson-2', studentId: 'student-2', instructorId: 'instructor-2', vehicleId: 'vehicle-2', startsAt: '2026-10-17T10:00:00.000Z', endsAt: '2026-10-17T11:00:00.000Z' })).toBe(false); });
  it('ignores a soft-deleted lesson', () => { expect(lessonConflicts({ ...existing, deletedAt: '2026-10-17T08:00:00.000Z' }, { id: 'lesson-2', studentId: 'student-1', instructorId: 'instructor-2', vehicleId: 'vehicle-2', startsAt: '2026-10-17T09:30:00.000Z', endsAt: '2026-10-17T10:30:00.000Z' })).toBe(false); });
});

describe('DrivingSchoolService demo, MEB documents & reminders', () => {
  const makeService = () => {
    const store = new Map<string, Record<string, unknown>>();
    const docHandle = (fullPath: string) => ({
      id: fullPath.split('/').pop() ?? 'doc-1',
      get: async () => ({ exists: store.has(fullPath), data: () => store.get(fullPath) }),
      set: async (data: Record<string, unknown>) => { store.set(fullPath, data); },
      create: async (data: Record<string, unknown>) => { store.set(fullPath, data); },
      update: async (patch: Record<string, unknown>) => { store.set(fullPath, { ...(store.get(fullPath) ?? {}), ...patch }); },
      delete: async () => { store.delete(fullPath); },
    });
    let seq = 0;
    const firebase = {
      db: {
        collection: (path: string) => ({
          doc: (id?: string) => docHandle(`${path}/${id || `auto-${++seq}`}`),
          limit: () => ({
            get: async () => ({
              docs: [...store.entries()]
                .filter(([k]) => k.startsWith(`${path}/`))
                .map(([, v]) => ({ data: () => v })),
            }),
          }),
        }),
      },
    };
    const tenant = {
      getTenantId: () => 'tenant-1',
      getUserId: () => 'user-1',
      getStore: () => ({ tenantId: 'tenant-1', userId: 'user-1', email: 'owner@kurs.com', displayName: 'Başarı Kursu', modules: ['drivingschool'] }),
    };
    const mail = {
      sendDrivingSchoolDemoNotification: jest.fn(async () => true),
      sendDrivingSchoolReminderEmail: jest.fn(async () => true),
    };
    const service = new DrivingSchoolService(firebase as never, tenant as never, mail as never);
    return { service, store, mail };
  };

  it('persists public demo requests and dispatches notification email', async () => {
    const { service, store, mail } = makeService();
    const res = await service.submitDemoRequest({
      schoolName: 'Anadolu Sürücü Kursu',
      contactName: 'Ali Demir',
      email: 'ali@anadolu.com',
      phone: '05321112233',
      note: '2 şubemiz var',
      lang: 'tr',
    });

    expect(res.received).toBe(true);
    expect(res.emailSent).toBe(true);
    expect(mail.sendDrivingSchoolDemoNotification).toHaveBeenCalledTimes(1);
    expect(store.has(`drivingSchoolDemoRequests/${res.id}`)).toBe(true);
  });

  it('uploads, retrieves and deletes student MEB document files with automatic docCount sync', async () => {
    const { service, store } = makeService();
    store.set('tenants/tenant-1/drivingSchoolStudents/st-1', {
      id: 'st-1',
      tenantId: 'tenant-1',
      fullName: 'Elif Kaya',
      email: 'elif@test.com',
      phone: '05331234567',
      licenseClass: 'B',
      status: 'active',
      documentCount: 0,
      docs: {},
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
      deletedAt: null,
    });

    const sampleB64 = Buffer.from('PDF-TEST-CONTENT').toString('base64');
    const uploaded = await service.uploadStudentDocument('st-1', 'healthReport', {
      fileName: 'saglik-raporu.pdf',
      mimeType: 'application/pdf',
      dataBase64: `data:application/pdf;base64,${sampleB64}`,
    });

    expect(uploaded.student.documentCount).toBe(1);
    expect(uploaded.student.docs?.healthReport).toBe(true);
    expect(uploaded.file.fileName).toBe('saglik-raporu.pdf');

    const fetched = await service.getStudentDocument('st-1', 'healthReport');
    expect(fetched.dataBase64).toBe(sampleB64);

    const removed = await service.deleteStudentDocument('st-1', 'healthReport', true);
    expect(removed.student.documentCount).toBe(0);
    expect(removed.student.docFiles?.healthReport).toBeUndefined();
  });

  it('sends email reminder and records reminder dispatch history', async () => {
    const { service, mail } = makeService();
    const rec = await service.sendReminder({
      channel: 'email',
      category: 'installment',
      recipientName: 'Elif Kaya',
      recipientEmail: 'elif@test.com',
      recipientPhone: '05331234567',
      subject: 'Taksit Hatırlatma',
      message: '1. taksitinizin vadesi gelmiştir.',
      targetId: 'acc-1:inst-1',
    });

    expect(rec.status).toBe('sent');
    expect(mail.sendDrivingSchoolReminderEmail).toHaveBeenCalledTimes(1);
    const history = await service.reminderHistory();
    expect(history).toHaveLength(1);
    expect(history[0].id).toBe(rec.id);
  });
});
