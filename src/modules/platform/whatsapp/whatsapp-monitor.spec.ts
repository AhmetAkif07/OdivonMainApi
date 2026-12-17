import { setOpsDatabase } from '../../../shared/ops-db/ops-db';
import { SqliteOpsDatabase } from '../../../shared/ops-db/sqlite-ops-db';
import { WhatsappGraphClient } from './whatsapp-graph.client';
import { WhatsappMessagingService } from './whatsapp-messaging.service';
import { WhatsappMonitorService } from './whatsapp-monitor.service';
import { WhatsappRepository } from './whatsapp.repository';

describe('WhatsappMonitorService', () => {
  let ops: SqliteOpsDatabase;
  let repo: WhatsappRepository;
  let graph: WhatsappGraphClient;
  let monitor: WhatsappMonitorService;
  const now = new Date();
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();

  beforeEach(async () => {
    ops = new SqliteOpsDatabase();
    setOpsDatabase(ops);
    repo = new WhatsappRepository();
    graph = new WhatsappGraphClient();
    const messaging = new WhatsappMessagingService(repo, graph);
    jest.spyOn(messaging, 'tokenFor').mockResolvedValue('tok');
    monitor = new WhatsappMonitorService(repo, graph, messaging);

    await repo.upsertAccount({
      wabaId: 'w1', tenantId: 't1', kind: 'customer', businessId: 'b1', name: 'Fit Salon', tokenEnc: 'secret',
      tokenExpiresAt: null, hasPaymentMethod: true, onboarding: null, status: 'active', statusDetail: null, connectedAt: ago(500),
    });
    await repo.upsertNumber({
      phoneNumberId: 'p1', wabaId: 'w1', tenantId: 't1', branchId: null, inboundProduct: 'gym', products: ['gym'],
      displayPhone: '+90 850 555 00 00', verifiedName: 'Fit', nameStatus: 'APPROVED', qualityRating: 'GREEN',
      messagingLimit: 'TIER_1K', status: 'CONNECTED', pinEnc: 'pin',
    });
    const msg = (id: string, status: string, minutes: number, extra: Record<string, unknown> = {}) =>
      repo.insertMessage({
        id, tenantId: 't1', product: 'gym', phoneNumberId: 'p1', recipient: '905321112233', wamid: `wamid.${id}`,
        kind: 'template', templateName: 'hatirlatma', status, createdAt: ago(minutes), ...extra,
      });
    await msg('m1', 'read', 30);
    await msg('m2', 'delivered', 60);
    await msg('m3', 'sent', 90);
    await msg('m4', 'error', 120, { wamid: null, errorCode: 131026, errorDetail: 'Alıcı WhatsApp kullanmıyor' });
    await msg('m5', 'read', 60 * 30);
    await repo.claimEvent('st:x:read', ago(10));
    await repo.upsertTemplate({ wabaId: 'w1', name: 'hatirlatma', language: 'tr', status: 'APPROVED' });
  });
  afterEach(() => {
    ops.close();
    setOpsDatabase(null);
  });

  it('summarises the last 24 hours', async () => {
    const o = (await monitor.overview(24, now)) as Extract<Awaited<ReturnType<WhatsappMonitorService['overview']>>, { ready: true }>;
    expect(o.ready).toBe(true);
    expect(o.messages).toMatchObject({ total: 4, delivered: 2, read: 1, failed: 1, pending: 1 });
    expect(o.messages.deliveryRate).toBeCloseTo(66.7);
    expect(o.errors[0]).toMatchObject({ code: 131026, count: 1 });
    expect(o.numbers).toMatchObject({ total: 1, green: 1, connected: 1 });
    expect(o.accounts).toMatchObject({ total: 1, customer: 1, active: 1 });
    expect(o.templates).toEqual({ APPROVED: 1 });
    expect(o.webhook.eventsInRange).toBe(1);
    expect(o.series.size).toBe('hour');
    expect(o.series.points).toHaveLength(24);
    expect(o.series.points.reduce((a, p) => a + p.total, 0)).toBe(4);
  });

  it('never returns tokens or PINs', async () => {
    const res = await monitor.accounts();
    const text = JSON.stringify(res);
    expect(text).not.toContain('secret');
    expect(res.accounts[0]).toMatchObject({ hasToken: true, numbers: [{ phoneNumberId: 'p1', hasPin: true, sent24h: 4, failed24h: 1 }] });
  });

  it('filters and pages messages', async () => {
    const failed = await monitor.messages({ status: 'failed' });
    expect(failed.items.map((m) => m.id)).toEqual(['m4']);
    const page = await monitor.messages({ limit: 2 });
    expect(page.items.map((m) => m.id)).toEqual(['m1', 'm2']);
    const next = await monitor.messages({ limit: 2, before: page.nextBefore! });
    expect(next.items.map((m) => m.id)).toEqual(['m3', 'm4']);
    expect((await monitor.messages({ errorCode: 131026 })).items.map((m) => m.id)).toEqual(['m4']);
    expect((await monitor.messages({ q: 'kullanmıyor' })).items.map((m) => m.id)).toEqual(['m4']);
  });

  it('refreshes a number from Meta', async () => {
    jest.spyOn(graph, 'getPhoneNumber').mockResolvedValue({ quality_rating: 'YELLOW', status: 'CONNECTED' } as never);
    const res = await monitor.refreshNumber('p1');
    expect(res.number).toMatchObject({ qualityRating: 'YELLOW' });
  });

  it('reports missing tables instead of failing', async () => {
    ops.db.exec('DROP TABLE wa_messages');
    const o = await monitor.overview(24, now);
    expect(o.ready).toBe(false);
    expect(o.health.missingTables).toEqual(['wa_messages']);
    await expect(monitor.messages({})).rejects.toThrow(/0007_whatsapp/);
  });
});
