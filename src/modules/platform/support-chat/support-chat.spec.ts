import { allowedLiveTopics } from '../../../shared/live/live.controller';
import { setLiveHub } from '../../../shared/live/live-hub';
import { setOpsDatabase } from '../../../shared/ops-db/ops-db';
import { SqliteOpsDatabase } from '../../../shared/ops-db/sqlite-ops-db';
import { FakeFirestore } from '../../../shared/testing/fake-firestore';
import { FakeLiveHubNamespace } from '../../../shared/testing/fake-live-hub';
import { TenantStore } from '../../../shared/tenancy/tenant.context';
import { corsFor } from '../../../config/cors';
import { PLATFORM_LIVE_HUB, SupportChatService, VISITOR_LIVE_HUB } from './support-chat.service';

const user = (over: Partial<TenantStore> = {}): TenantStore =>
  ({ tenantId: 't1', userId: 'u1', role: 'owner', modules: ['gym'], email: 'u1@x.com', displayName: 'Ali', accountType: 'staff', ...over }) as TenantStore;
const agent = { uid: 'admin1', email: 'destek@odivon.com' };
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('SupportChatService', () => {
  let ops: SqliteOpsDatabase;
  let fs: FakeFirestore;
  let hub: FakeLiveHubNamespace;
  let chat: SupportChatService;

  beforeEach(() => {
    ops = new SqliteOpsDatabase();
    setOpsDatabase(ops);
    hub = new FakeLiveHubNamespace();
    setLiveHub(hub);
    fs = new FakeFirestore();
    fs.docs.set('tenants/t1', { name: 'Fit Salon', modules: ['gym'] });
    fs.docs.set('tenants/t2', { name: 'Pati Klinik', modules: ['vet'] });
    chat = new SupportChatService({ db: fs } as never);
  });
  afterEach(() => {
    ops.close();
    setOpsDatabase(null);
    setLiveHub(null);
  });

  it('starts a conversation with product and tenant, and continues the open one', async () => {
    const first = await chat.start(user(), { message: '  Turnike çalışmıyor ' });
    expect(first.conversation).toMatchObject({
      tenantName: 'Fit Salon',
      product: 'gym',
      productLabel: 'Spor Salonu',
      status: 'open',
      unreadAgent: 1,
      messageCount: 1,
      lastMessagePreview: 'Turnike çalışmıyor',
    });
    const again = await chat.start(user(), { message: 'Hâlâ bekliyorum' });
    expect(again.conversation.id).toBe(first.conversation.id);
    expect(again.messages.map((m) => m.body)).toEqual(['Turnike çalışmıyor', 'Hâlâ bekliyorum']);
    expect(again.conversation.unreadAgent).toBe(2);
    expect(await chat.listMine(user())).toHaveLength(1);
  });

  it('keeps users to their own conversations and members out', async () => {
    const { conversation } = await chat.start(user(), { message: 'merhaba' });
    await expect(chat.userMessages(user({ userId: 'u2' }), conversation.id)).rejects.toThrow('erişiminiz yok');
    await expect(chat.userMessage(user({ tenantId: 't2' }), conversation.id, 'x')).rejects.toThrow('erişiminiz yok');
    await expect(chat.start(user({ accountType: 'gym_member' }), { message: 'x' })).rejects.toThrow('işletme kullanıcıları');
  });

  it('agent reply signals the user, read counters reset, closing and rewriting reopens', async () => {
    const { conversation } = await chat.start(user(), { message: 'yardım' });
    const userSocket = hub.follow('t1', [`support.chat:${conversation.id}`]);
    const panelSocket = hub.follow(PLATFORM_LIVE_HUB, ['support.inbox']);

    await chat.agentReply(conversation.id, agent, 'Bakıyoruz');
    await settle();
    expect(userSocket.messages().map((m) => m.topic)).toEqual([`support.chat:${conversation.id}`]);
    expect(panelSocket.messages().at(-1)).toMatchObject({ topic: 'support.inbox', data: { conversationId: conversation.id } });

    let state = (await chat.get(conversation.id)).conversation;
    expect(state).toMatchObject({ unreadAgent: 0, unreadUser: 1, lastAuthor: 'agent', assignedTo: 'destek@odivon.com' });
    await chat.userRead(user(), conversation.id);
    expect((await chat.get(conversation.id)).conversation.unreadUser).toBe(0);

    state = await chat.update(conversation.id, agent, { status: 'closed' });
    expect(state.status).toBe('closed');
    expect(state.closedAt).not.toBeNull();
    await chat.userMessage(user(), conversation.id, 'bir sorum daha var');
    state = (await chat.get(conversation.id)).conversation;
    expect(state).toMatchObject({ status: 'open', closedAt: null, unreadAgent: 1 });

    const all = await chat.agentMessages(conversation.id);
    expect(all.map((m) => m.author)).toEqual(['user', 'agent', 'system', 'user']);
    expect(await chat.agentMessages(conversation.id, all[1].id)).toHaveLength(2);
  });

  it('lists the inbox grouped by product and tenant with filters', async () => {
    await chat.start(user(), { message: 'gym 1' });
    await chat.start(user({ userId: 'u2' }), { message: 'gym 2' });
    const vet = await chat.start(user({ tenantId: 't2', userId: 'v1', modules: ['vet'] }), { message: 'vet' });
    await chat.start(user({ tenantId: 't3', userId: 'x1', modules: ['gym', 'vet'] }), { message: 'çok ürünlü' });
    await chat.agentReply(vet.conversation.id, agent, 'ok');

    const all = await chat.list({});
    expect(all.totals).toEqual({ total: 4, open: 4, unread: 3 });
    expect(all.groups.products).toEqual(
      expect.arrayContaining([
        { key: 'gym', label: 'Spor Salonu', total: 2, open: 2, unread: 2 },
        { key: 'vet', label: 'Veteriner', total: 1, open: 1, unread: 0 },
        { key: 'unknown', label: 'Ürün belirtilmemiş', total: 1, open: 1, unread: 1 },
      ]),
    );
    expect(all.groups.tenants.find((g) => g.key === 't1')).toMatchObject({ label: 'Fit Salon', total: 2 });

    expect((await chat.list({ product: 'gym' })).conversations).toHaveLength(2);
    expect((await chat.list({ product: 'unknown' })).conversations).toHaveLength(1);
    expect((await chat.list({ tenantId: 't2' })).conversations.map((c) => c.tenantName)).toEqual(['Pati Klinik']);
    expect((await chat.list({ search: 'pati' })).conversations).toHaveLength(1);

    await chat.update(vet.conversation.id, agent, { status: 'closed' });
    const open = await chat.list({ status: 'open' });
    expect(open.totals.total).toBe(3);
    expect(open.groups.products.find((g) => g.key === 'vet')).toBeUndefined();
  });

  it('lets staff of any product follow support topics but not the panel inbox', () => {
    expect(allowedLiveTopics(user({ modules: ['vet'] }), ['support.chat', 'support.chat:abc', 'support.inbox'])).toEqual([
      'support.chat',
      'support.chat:abc',
    ]);
    expect(allowedLiveTopics(user({ accountType: 'gym_member' }), ['support.chat'])).toEqual([]);
  });

  it('lets a landing-page visitor chat with a secret token, grouped by product in the panel', async () => {
    const panel = hub.follow(PLATFORM_LIVE_HUB, ['support.inbox']);
    const started = await chat.startVisitor({
      product: 'cyber-ready',
      message: 'Fiyat alabilir miyim?',
      name: 'Ayşe',
      email: 'AYSE@x.com',
      pageUrl: 'https://cyber.odivon.com/fiyat?utm_source=ads#top',
    });
    const { id } = started.conversation;
    expect(started.token).toMatch(/^[0-9a-f]{48}$/);
    expect(started.conversation).toEqual(expect.objectContaining({ name: 'Ayşe', email: 'ayse@x.com', productLabel: 'Siber Hazırlık' }));
    expect(started.conversation).not.toHaveProperty('tenantId');
    await settle();
    expect(panel.messages().at(-1)).toMatchObject({ topic: 'support.inbox', data: { conversationId: id, product: 'cyber-ready' } });

    // Wrong or missing token: as if it did not exist. App users cannot reach it either.
    await expect(chat.visitorMessages(id, 'nope')).rejects.toThrow('bulunamadı');
    await expect(chat.visitorMessages(id, '')).rejects.toThrow('eksik');
    await expect(chat.userMessages(user(), id)).rejects.toThrow('erişiminiz yok');

    const visitorSocket = hub.follow(VISITOR_LIVE_HUB, [`support.visitor:${id}`]);
    await chat.agentReply(id, agent, 'Merhaba Ayşe');
    await settle();
    expect(visitorSocket.messages().map((m) => m.topic)).toEqual([`support.visitor:${id}`]);
    expect((await chat.visitorConversation(id, started.token)).conversation.unreadUser).toBe(1);
    await chat.visitorRead(id, started.token);
    await chat.visitorMessage(id, started.token, 'Teşekkürler');
    await chat.visitorContact(id, started.token, { email: 'yeni@x.com' });

    const list = await chat.list({ product: 'cyber-ready' });
    expect(list.conversations[0]).toMatchObject({
      channel: 'web',
      pageUrl: 'https://cyber.odivon.com/fiyat',
      userEmail: 'yeni@x.com',
      tenantName: 'Tanıtım sayfası ziyaretçisi',
      unreadAgent: 1,
      unreadUser: 0,
    });
    expect(list.groups.products).toEqual([expect.objectContaining({ key: 'cyber-ready', label: 'Siber Hazırlık', total: 1 })]);
    expect((await chat.visitorMessages(id, started.token)).map((m) => m.author)).toEqual(['user', 'agent', 'user']);

    await expect(chat.startVisitor({ product: 'Bad Code!', message: 'x' })).rejects.toThrow('ürün kodu');
  });

  it('opens the visitor endpoints to any origin without credentials', () => {
    const allowed = new Set(['https://admin.odivon.com']);
    expect(corsFor('/api/v1/support/chat/public/conversations', 'https://www.example.com', allowed)).toMatchObject({ origin: true, credentials: false });
    expect(corsFor('/api/v1/platform/support-chat', 'https://www.example.com', allowed)).toMatchObject({ origin: false });
  });
});
