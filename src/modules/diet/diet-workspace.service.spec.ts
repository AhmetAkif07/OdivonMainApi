import { FakeFirestore } from '../../shared/testing/fake-firestore';
import { TenantContext, TenantStore } from '../../shared/tenancy/tenant.context';
import { DietWorkspaceService } from './diet-workspace.service';
import { DietRepository } from './diet.repository';
import { DietService } from './diet.service';

const owner: TenantStore = {
  tenantId: 'clinic-a',
  userId: 'clinic-a-owner',
  role: 'owner',
  modules: ['diet'],
  email: 'owner@clinic.test',
  displayName: 'Dyt. Deniz Arslan',
};

const reception: TenantStore = {
  tenantId: 'clinic-a',
  userId: 'clinic-a-desk',
  role: 'user',
  modules: ['diet'],
  email: 'desk@clinic.test',
  permissions: { dietClients: ['view', 'create', 'update'], dietSchedule: ['view', 'create', 'update'], dietMessages: ['view', 'create'] },
};

function setup() {
  const db = new FakeFirestore();
  const tenant = new TenantContext();
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const repo = new DietRepository({ db } as never, tenant, audit as never);
  const diet = new DietService(repo, tenant, { listByCurrentTenant: jest.fn().mockResolvedValue([]) } as never);
  const service = new DietWorkspaceService(repo, tenant, diet);
  return { tenant, service, diet };
}

const webClient = {
  id: 'c-local-1',
  firstName: 'Elif',
  lastName: 'Kaya',
  email: 'Elif@Ornek.com',
  phone: '',
  birthDate: '1990-04-12',
  sex: 'female',
  heightCm: 165,
  startWeightKg: 82,
  targetWeightKg: 68,
  activity: 'light',
  program: 'weight_loss',
  conditions: ['İnsülin direnci'],
  allergies: [],
  consentAt: null,
  status: 'active',
  createdAt: '2026-10-01T09:00:00.000Z',
  clinicalNotes: 'Metformin',
  packageTitle: '3 aylık paket',
};

describe('DietWorkspaceService', () => {
  it('moves panel records into the shared collections and reads them back in panel shape', async () => {
    const { tenant, service, diet } = setup();
    await tenant.run(owner, async () => {
      const result = await service.applyChanges({
        clients: { upsert: [webClient] },
        measurements: { upsert: [{ id: 'm-1', clientId: 'c-local-1', date: '2026-11-01', weightKg: 78, waistCm: 90, neckCm: 35, note: '' }] },
        plans: { upsert: [{ id: 'p-1', clientId: 'c-local-1', title: 'Kasım', startDate: '2026-11-01', endDate: '2026-11-30', kcal: 1600, proteinPct: 25, carbPct: 45, fatPct: 30, meals: [{ name: 'Kahvaltı', time: '08:00', kcal: 400, items: [{ foodId: 'f-1', name: 'Yumurta' }] }], status: 'active', notes: '' }] },
        consultations: { upsert: [{ id: 'k-1', clientId: 'c-local-1', at: '2026-12-20T10:00:00.000Z', channel: 'video', status: 'scheduled', adherence: null, notes: 'ilk', nextAction: '' }] },
        labs: { upsert: [{ id: 'lab-1', clientId: 'c-local-1', date: '2026-11-02', hba1cPct: 5.9 }] },
        glp1Profiles: { upsert: [{ clientId: 'c-local-1', stage: 'glp1_initiation', agentName: 'Ozempic' }] },
        foods: { upsert: [{ id: 'f-custom', name: 'Ev yoğurdu', kcal: 60, isCustom: true }], delete: ['seed-food-3'] },
        activity: { upsert: [{ id: 'a-1', at: '2026-11-01T10:00:00Z', icon: 'person_add', tone: 'positive', title: 'Yeni danışan', detail: 'Elif Kaya' }] },
        bogus: { upsert: [{ id: 'x' }] },
      });
      expect(result.rejected).toEqual([]);
      expect(result.applied).toBe(9);

      // The mobile app's record routes see the same client, with the measurement applied.
      expect(await diet.getClient('c-local-1')).toMatchObject({ email: 'elif@ornek.com', currentWeightKg: 78, waistCm: 90 });
      expect(await diet.listPlans({ clientId: 'c-local-1' })).toHaveLength(1);

      const ws = await service.workspace();
      expect(ws.clients[0]).toMatchObject({ id: 'c-local-1', birthDate: '1990-04-12', createdAt: '2026-10-01T09:00:00.000Z', packageTitle: '3 aylık paket' });
      expect(ws.measurements[0]).toMatchObject({ id: 'm-1', weightKg: 78, neckCm: 35 });
      expect(ws.measurements[0]).not.toHaveProperty('muscleMassKg');
      expect(ws.plans[0]).toMatchObject({ meals: [{ name: 'Kahvaltı', items: [{ foodId: 'f-1' }] }] });
      expect(ws.consultations[0]).toEqual({ id: 'k-1', clientId: 'c-local-1', at: '2026-12-20T10:00:00.000Z', channel: 'video', status: 'scheduled', adherence: null, notes: 'ilk', nextAction: '' });
      expect(ws.labs[0]).toEqual({ id: 'lab-1', clientId: 'c-local-1', date: '2026-11-02', hba1cPct: 5.9 });
      expect(ws.glp1Profiles[0]).toEqual({ clientId: 'c-local-1', stage: 'glp1_initiation', agentName: 'Ozempic' });
      expect(ws.foods).toEqual([{ id: 'f-custom', name: 'Ev yoğurdu', kcal: 60, isCustom: true }]);
      expect(ws.removedFoodIds).toEqual(['seed-food-3']);
      expect(ws.activity).toHaveLength(1);

      // Updates merge, deletes are soft and re-sync the client's weight.
      await service.applyChanges({
        clients: { upsert: [{ ...webClient, status: 'paused' }] },
        measurements: { delete: ['m-1'] },
      });
      const after = await service.workspace();
      expect(after.clients[0]).toMatchObject({ status: 'paused' });
      expect(after.measurements).toEqual([]);
      expect(await diet.getClient('c-local-1')).toMatchObject({ currentWeightKg: 82, lastMeasuredAt: null });
    });
  });

  it('rejects records it cannot place and keeps clinical data away from reception', async () => {
    const { tenant, service } = setup();
    await tenant.run(owner, () => service.applyChanges({ clients: { upsert: [webClient] } }));
    await tenant.run(reception, async () => {
      const result = await service.applyChanges({
        clients: { upsert: [{ ...webClient, phone: '0555', clinicalNotes: 'silindi', conditions: [] }] },
        measurements: { upsert: [{ id: 'm-2', clientId: 'c-local-1', weightKg: 70 }] },
        consultations: { upsert: [{ id: 'k-2', clientId: 'missing', at: '2026-12-20T10:00:00Z', channel: 'clinic' }, { id: 'bad/id' }] },
      });
      expect(result.applied).toBe(1);
      expect(result.rejected.map((r) => r.id)).toEqual(['m-2', 'k-2', 'bad/id']);
      const ws = await service.workspace();
      expect(ws.clients[0]).toMatchObject({ phone: '0555' });
      expect(ws.clients[0]).not.toHaveProperty('clinicalNotes');
      expect(ws.measurements).toEqual([]);
    });
    await tenant.run(owner, async () => {
      expect((await service.workspace()).clients[0]).toMatchObject({ clinicalNotes: 'Metformin', conditions: ['İnsülin direnci'] });
    });
  });

  it('syncs portal messages, tasks, requests and read markers', async () => {
    const { tenant, service, diet } = setup();
    await tenant.run(owner, async () => {
      await service.applyChanges({ clients: { upsert: [webClient] } });
      const result = await service.applyPortalChanges({
        messages: { upsert: [{ id: 'g-1', clientId: 'c-local-1', author: 'dietitian', authorName: 'Dyt. Deniz', body: 'Size yeni bir görev atadım.', at: 'x', attachments: [{ id: 'f', name: 'a.png', mimeType: 'image/png', sizeBytes: 1, kind: 'image', url: 'blob:abc' }], taskId: 't-1' }, { id: 'g-2', clientId: 'c-local-1', author: 'member', body: 'sahte' }] },
        tasks: { upsert: [{ id: 't-1', clientId: 'c-local-1', title: 'Su takibi', description: '', category: 'water', dueDate: null, status: 'open' }] },
        requests: { upsert: [{ id: 'r-1', clientId: 'c-local-1', type: 'appointment', subject: 'Randevu', detail: '', status: 'open', preferredDate: '2026-12-21' }] },
      });
      expect(result.rejected.map((r) => r.id)).toEqual(['g-2']);
      // Re-sending the same message does not duplicate it.
      await service.applyPortalChanges({ messages: { upsert: [{ id: 'g-1', clientId: 'c-local-1', author: 'dietitian', body: 'tekrar' }] } });
      await service.applyPortalChanges({
        tasks: { upsert: [{ id: 't-1', status: 'done', completionNote: 'tamam' }] },
        requests: { upsert: [{ id: 'r-1', status: 'resolved', response: 'Onaylandı' }] },
        readMarkers: { upsert: [{ clientId: 'c-local-1', dietitianReadAt: '2026-12-12T10:00:00Z', memberReadAt: null }] },
      });

      const ws = await service.portalWorkspace();
      expect(ws.messages).toHaveLength(1);
      expect(ws.messages[0]).toMatchObject({ id: 'g-1', body: 'Size yeni bir görev atadım.', attachments: [], taskId: 't-1' });
      expect(ws.tasks[0]).toMatchObject({ id: 't-1', status: 'done', completionNote: 'tamam' });
      expect(ws.tasks[0].completedAt).toEqual(expect.any(String));
      expect(ws.requests[0]).toMatchObject({ id: 'r-1', status: 'resolved', response: 'Onaylandı', preferredDate: '2026-12-21' });
      expect(ws.readMarkers[0]).toMatchObject({ clientId: 'c-local-1', dietitianReadAt: expect.any(String) });
      expect((await diet.listConversations())[0]).toMatchObject({ unreadForStaff: 0, unreadForMember: 1 });

      const later = await service.portalWorkspace('2999-01-01T00:00:00Z');
      expect(later).toMatchObject({ partial: true, messages: [] });
      expect(later.tasks).toHaveLength(1);
    });
  });

  it('keeps the finance workspace as one document', async () => {
    const { tenant, service } = setup();
    await tenant.run(owner, async () => {
      expect(await service.finance()).toBeNull();
      await service.saveFinance({ entries: [{ id: 'e1', amount: 1500 }] });
      expect(await service.finance()).toEqual({ entries: [{ id: 'e1', amount: 1500 }] });
    });
  });
});
