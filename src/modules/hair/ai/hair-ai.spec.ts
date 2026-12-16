import type Anthropic from '@anthropic-ai/sdk';
import { TenantContext, TenantStore } from '../../../shared/tenancy/tenant.context';
import { FakeFirestore } from '../../../shared/testing/fake-firestore';
import { HairAppointmentsService } from '../appointments/hair-appointments.service';
import { HairReportsService } from '../reports/hair-reports.service';
import { HairStore } from '../shared/hair-store';
import { HairAiModel, HairAiRequest, hairAiModelFromEnv } from './hair-ai.model';
import { redactForAi, shortName } from './hair-ai.redact';
import { HairAiService } from './hair-ai.service';

const OWNER: TenantStore = { tenantId: 't1', userId: 'owner-1', role: 'owner', modules: ['hair'], email: 'o@salon.test' };

function message(content: unknown[], stop_reason: string): Anthropic.Beta.BetaMessage {
  return {
    id: 'msg',
    type: 'message',
    role: 'assistant',
    model: 'fake',
    content,
    stop_reason,
    usage: { input_tokens: 100, output_tokens: 20 },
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

describe('hair AI', () => {
  let context: TenantContext;
  let store: HairStore;
  let reports: { dashboard: jest.Mock; daily: jest.Mock; revenue: jest.Mock };
  let service: HairAiService;
  const asOwner = <T>(fn: () => Promise<T>) => context.run(OWNER, fn);

  beforeEach(() => {
    context = new TenantContext();
    store = new HairStore({ db: new FakeFirestore(), auth: {} } as never, context);
    reports = {
      dashboard: jest.fn(async () => ({
        todayRevenue: 1250,
        recentAppointments: [{ customerName: 'Ayşe Yılmaz', customerPhone: '+905321112233', staffName: 'Elif' }],
      })),
      daily: jest.fn(),
      revenue: jest.fn(),
    };
    service = new HairAiService(store, reports as unknown as HairReportsService, {} as HairAppointmentsService);
  });

  it('is off without an API key', async () => {
    expect(hairAiModelFromEnv({}).isConfigured()).toBe(false);
    expect(hairAiModelFromEnv({ ANTHROPIC_API_KEY: 'sk-test' }).isConfigured()).toBe(true);
    service.useModel(hairAiModelFromEnv({}));
    await expect(asOwner(() => service.campaignText({ goal: 'boyaya indirim', channel: 'sms' }))).rejects.toThrow(
      /etkin değil/,
    );
  });

  it('returns campaign drafts and counts usage', async () => {
    const model = new FakeModel([
      message([{ type: 'text', text: JSON.stringify({ variants: ['A metni', 'B metni', 'C metni', 'D'] }) }], 'end_turn'),
    ]);
    service.useModel(model);
    const result = await asOwner(() =>
      service.campaignText({ goal: 'Kasımda boyaya %20 indirim', channel: 'sms', salonName: 'Salon Elif' }),
    );
    expect(result.variants).toEqual(['A metni', 'B metni', 'C metni']);
    const prompt = JSON.stringify(model.requests[0]!.messages);
    expect(prompt).toContain('Kasımda boyaya %20 indirim');
    expect(prompt).toContain('Salon Elif');
    const status = await asOwner(() => service.status());
    expect(status.usage.requests).toBe(1);
    expect(status.usage.inputTokens).toBe(100);
    expect(status.plan).toBe('free');
  });

  it('answers with report tools and never sends contact details', async () => {
    const model = new FakeModel([
      message([{ type: 'tool_use', id: 'tu1', name: 'get_dashboard', input: {} }], 'tool_use'),
      message([{ type: 'text', text: 'Bugün 1.250 ₺ ciro yaptınız.' }], 'end_turn'),
    ]);
    service.useModel(model);
    const result = await asOwner(() =>
      service.assistant({ messages: [{ role: 'user', content: 'Bugün ne kadar ciro yaptık?' }] }),
    );
    expect(result.answer).toBe('Bugün 1.250 ₺ ciro yaptınız.');
    expect(reports.dashboard).toHaveBeenCalled();
    const toolTurn = JSON.stringify(model.requests[1]!.messages);
    expect(toolTurn).toContain('1250');
    expect(toolTurn).toContain('Ayşe Y.');
    expect(toolTurn).not.toContain('Yılmaz');
    expect(toolTurn).not.toContain('905321112233');
  });

  it('redacts nested data', () => {
    expect(shortName('Ayşe Nur Yılmaz')).toBe('Ayşe Y.');
    expect(redactForAi({ a: [{ phone: '1', email: 'x', notes: 'n', lastName: 'Kaya', amount: 5 }] })).toEqual({
      a: [{ lastName: 'K.', amount: 5 }],
    });
  });
});
