import { createHmac } from 'crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { TenantContext, TenantStore } from '../../../shared/tenancy/tenant.context';
import { FakeFirestore } from '../../../shared/testing/fake-firestore';
import { HairAppointmentsService } from '../appointments/hair-appointments.service';
import { HairBookingService } from '../booking/hair-booking.service';
import { HairCustomersService } from '../customers/hair-customers.service';
import { HairNotificationsService } from '../notifications/hair-notifications.service';
import { HairWhatsAppService } from '../notifications/whatsapp/hair-whatsapp.service';
import { HairReportsService } from '../reports/hair-reports.service';
import { HairDoc, HairStore } from '../shared/hair-store';
import { TenantService } from '../../tenant/tenant.service';
import { HairAiModel, HairAiRequest } from './hair-ai.model';
import { HairAiService } from './hair-ai.service';
import { HairWaAgentService, toMessages } from './whatsapp/hair-wa-agent.service';
import { HairWaInboxService } from './whatsapp/hair-wa-inbox.service';
import { templateWinbackMessage, winbackCandidates } from './winback/winback-candidates';

const OWNER: TenantStore = { tenantId: 't1', userId: 'owner-1', role: 'owner', modules: ['hair'], email: 'o@salon.test' };

function message(content: unknown[], stop_reason: string): Anthropic.Beta.BetaMessage {
  return {
    id: 'msg',
    type: 'message',
    role: 'assistant',
    model: 'fake',
    content,
    stop_reason,
    usage: { input_tokens: 10, output_tokens: 5 },
  } as unknown as Anthropic.Beta.BetaMessage;
}

class FakeModel implements HairAiModel {
  readonly name = 'fake';
  readonly requests: HairAiRequest[] = [];
  constructor(private readonly replies: Anthropic.Beta.BetaMessage[]) {}
  isConfigured() {
    return true;
  }
  async create(request: HairAiRequest) {
    this.requests.push(JSON.parse(JSON.stringify(request)) as HairAiRequest);
    return this.replies.shift()!;
  }
}

const customer = (id: string, fields: Record<string, unknown> = {}): HairDoc =>
  ({ id, firstName: 'Ayşe', lastName: 'Yılmaz', phone: '+905321112233', createdAt: '', updatedAt: '', ...fields }) as unknown as HairDoc;
const visit = (customerId: string, date: string, serviceName = 'Saç Boyama', totalPrice = 1000): HairDoc =>
  ({ id: `${customerId}-${date}`, customerId, date, status: 'completed', staffName: 'Elif Kaya', totalPrice, services: [{ serviceName }] }) as unknown as HairDoc;

describe('win-back candidates', () => {
  const today = '2026-11-14';

  it('uses each customer\'s own rhythm', () => {
    // every 6 weeks (42 days), last visit 70 days ago → late
    const regular = [visit('a', '2026-05-15'), visit('a', '2026-06-26'), visit('a', '2026-08-07'), visit('a', '2026-09-05')];
    // monthly customer seen 20 days ago → not late
    const fresh = [visit('b', '2026-08-25'), visit('b', '2026-09-25'), visit('b', '2026-10-25')];
    const items = winbackCandidates({
      today,
      defaultIntervalDays: 30,
      customers: [customer('a', { totalSpent: 4000, consentCommercialIys: true }), customer('b')],
      completed: [...regular, ...fresh],
      upcomingCustomerIds: new Set(),
    });
    expect(items.map((i) => i.customerId)).toEqual(['a']);
    const a = items[0]!;
    expect(a.intervalBasis).toBe('personal');
    expect(a.intervalDays).toBe(42);
    expect(a.daysSince).toBe(70);
    expect(a.level).toBe('due');
    expect(a.topService).toBe('Saç Boyama');
    expect(a.favouriteStaff).toBe('Elif Kaya');
    expect(a.avgTicket).toBe(1000);
    expect(a.consentCommercialIys).toBe(true);
  });

  it('falls back to the salon interval and skips upcoming, passive and phoneless customers', () => {
    const items = winbackCandidates({
      today,
      defaultIntervalDays: 30,
      customers: [
        customer('one', { lastVisitDate: '2026-08-01' }),
        customer('booked', { lastVisitDate: '2026-08-01' }),
        customer('passive', { lastVisitDate: '2026-08-01', active: false }),
        customer('nophone', { lastVisitDate: '2026-08-01', phone: '' }),
        customer('ancient', { lastVisitDate: '2024-01-01' }),
      ],
      completed: [],
      upcomingCustomerIds: new Set(['booked']),
    });
    expect(items.map((i) => i.customerId)).toEqual(['one']);
    expect(items[0]!.intervalBasis).toBe('salon');
    expect(items[0]!.level).toBe('risk'); // 105 days vs 30
  });

  it('template carries name, service, link and the İYS line for SMS', () => {
    const text = templateWinbackMessage({
      firstName: 'Ayşe',
      salonName: 'Salon Elif',
      topService: 'Saç Boyama',
      offer: 'Bu hafta boyada %15 indirim',
      bookingUrl: 'hair.odivon.com/r/elif',
      channel: 'sms',
    });
    expect(text).toContain('Merhaba Ayşe');
    expect(text).toContain('saç boyama');
    expect(text).toContain('%15 indirim.');
    expect(text).toContain('hair.odivon.com/r/elif');
    expect(text).toContain('RET');
  });
});

describe('WhatsApp assistant', () => {
  let context: TenantContext;
  let db: FakeFirestore;
  let store: HairStore;
  let ai: HairAiService;
  let booking: { bookableServices: jest.Mock; bookableStaff: jest.Mock; freeSlots: jest.Mock; assertBookableDate: jest.Mock };
  let appointments: { save: jest.Mock; setStatus: jest.Mock };
  let notifications: { notifyStaff: jest.Mock };
  let whatsapp: { sendText: jest.Mock };
  let agent: HairWaAgentService;
  let inbox: HairWaInboxService;
  const asOwner = <T>(fn: () => Promise<T>) => context.run(OWNER, fn);

  beforeEach(async () => {
    context = new TenantContext();
    db = new FakeFirestore();
    store = new HairStore({ db, auth: {} } as never, context);
    ai = new HairAiService(store, {} as HairReportsService, {} as HairAppointmentsService);
    booking = {
      bookableServices: jest.fn(async () => [{ id: 's1', name: 'Saç Kesimi', durationMinutes: 45, price: 600 }]),
      bookableStaff: jest.fn(async () => [{ id: 'st1', firstName: 'Elif', lastName: 'Kaya' }]),
      freeSlots: jest.fn(async () => [{ time: '14:00', staffId: 'st1' }, { time: '15:00', staffId: 'st1' }]),
      assertBookableDate: jest.fn(),
    };
    appointments = {
      save: jest.fn(async () => ({ id: 'ap1', status: 'confirmed', customerName: 'Ayşe Yılmaz', staffName: 'Elif Kaya', endTime: '14:45' })),
      setStatus: jest.fn(),
    };
    notifications = { notifyStaff: jest.fn() };
    whatsapp = { sendText: jest.fn(async () => ({ ok: true, providerMessageId: 'wamid.out' })) };
    const customers = { findOrCreateByPhone: jest.fn(async () => ({ id: 'c1' })) };
    const tenants = { getById: jest.fn(async () => ({ id: 't1', name: 'Salon Elif', status: 'active', modules: ['hair'] })) };
    agent = new HairWaAgentService(
      store,
      ai,
      booking as unknown as HairBookingService,
      appointments as unknown as HairAppointmentsService,
      customers as unknown as HairCustomersService,
      notifications as unknown as HairNotificationsService,
    );
    inbox = new HairWaInboxService(
      store,
      context,
      tenants as unknown as TenantService,
      ai,
      agent,
      whatsapp as unknown as HairWhatsAppService,
      notifications as unknown as HairNotificationsService,
    );
    await asOwner(async () => {
      await store.ref('hairBranches', 'b1').set({ id: 'b1', name: 'Merkez', workDayStart: '09:00', workDayEnd: '20:00', deletedAt: null });
      await store.ref('hairAiConfig', 'whatsapp').set({ id: 'whatsapp', enabled: true, phoneNumberId: '555', branchId: 'b1', deletedAt: null });
    });
    await db.collection('hairWhatsAppNumbers').doc('555').set({ tenantId: 't1', branchId: 'b1' });
  });

  it('turns a conversation into API turns that start and end with the customer', () => {
    expect(
      toMessages([
        { role: 'ai', text: 'Merhaba' },
        { role: 'customer', text: 'Yarın kesim?' },
        { role: 'customer', text: 'Öğleden sonra' },
      ]),
    ).toEqual([{ role: 'user', content: 'Yarın kesim?\nÖğleden sonra' }]);
  });

  it('test chat books nothing', async () => {
    const model = new FakeModel([
      message([{ type: 'tool_use', id: 't1', name: 'book_appointment', input: { date: '2099-01-02', startTime: '14:00', serviceIds: ['s1'], firstName: 'Ali', lastName: 'Can' } }], 'tool_use'),
      message([{ type: 'text', text: 'Randevunuz oluşturuldu.' }], 'end_turn'),
    ]);
    ai.useModel(model);
    const result = await asOwner(() => inbox.simulate({ messages: [{ role: 'customer', text: 'Evet onaylıyorum' }] }));
    expect(result.reply).toBe('Randevunuz oluşturuldu.');
    expect(appointments.save).not.toHaveBeenCalled();
    expect(result.actions[0]!.type).toBe('booked');
    // salon data reaches the model
    expect(JSON.stringify(model.requests[0]!.system)).toContain('Saç Kesimi');
  });

  it('answers a webhook message, books when asked, and ignores the same message twice', async () => {
    const model = new FakeModel([
      message(
        [{ type: 'tool_use', id: 't1', name: 'book_appointment', input: { date: '2099-01-02', startTime: '14:00', serviceIds: ['s1'], firstName: 'Ayşe', lastName: 'Yılmaz' } }],
        'tool_use',
      ),
      message([{ type: 'text', text: 'Randevunuz 2 Ocak 14:00 için alındı.' }], 'end_turn'),
    ]);
    ai.useModel(model);
    const payload = {
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: '555' },
                contacts: [{ wa_id: '905321112233', profile: { name: 'Ayşe' } }],
                messages: [{ id: 'wamid.1', from: '905321112233', type: 'text', text: { body: 'Evet, onaylıyorum' } }],
              },
            },
          ],
        },
      ],
    };
    await inbox.handleWebhook(payload);
    await inbox.handleWebhook(payload);
    expect(appointments.save).toHaveBeenCalledTimes(1);
    expect(appointments.save.mock.calls[0]![2]).toEqual({ publicRequest: true, source: 'whatsapp' });
    expect(whatsapp.sendText).toHaveBeenCalledTimes(1);
    expect(whatsapp.sendText.mock.calls[0]![0]).toMatchObject({ to: '+905321112233', fromPhoneNumberId: '555' });
    const conversation = await asOwner(() => inbox.conversation('905321112233'));
    expect(conversation.messages.map((m) => m.role)).toEqual(['customer', 'ai']);
    expect(conversation.bookings).toBe(1);
  });

  it('stays quiet once staff took over', async () => {
    const model = new FakeModel([]);
    ai.useModel(model);
    await asOwner(async () => {
      await store.ref('hairWaConversations', '905321112233').set({
        id: '905321112233',
        phone: '+905321112233',
        mode: 'human',
        messages: [],
        deletedAt: null,
      });
    });
    await inbox.handleWebhook({
      entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '555' }, messages: [{ id: 'w2', from: '905321112233', type: 'text', text: { body: 'Merhaba' } }] } }] }],
    });
    expect(model.requests).toHaveLength(0);
    expect(whatsapp.sendText).not.toHaveBeenCalled();
    expect(notifications.notifyStaff).toHaveBeenCalled();
  });

  it('checks the Meta signature when an app secret is set', () => {
    const body = Buffer.from('{"a":1}');
    process.env['WHATSAPP_APP_SECRET'] = 'sec';
    try {
      const good = `sha256=${createHmac('sha256', 'sec').update(body).digest('hex')}`;
      expect(inbox.verifySignature(body, good)).toBe(true);
      expect(inbox.verifySignature(body, 'sha256=00')).toBe(false);
    } finally {
      delete process.env['WHATSAPP_APP_SECRET'];
    }
  });
});
