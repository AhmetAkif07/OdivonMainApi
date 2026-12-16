import Anthropic from '@anthropic-ai/sdk';

/** Default model for salon AI features; override with `HAIR_AI_MODEL`. */
export const HAIR_AI_DEFAULT_MODEL = 'claude-sonnet-5-5';
/** Customer chat (WhatsApp assistant): many short turns, so the fast low-cost model; `HAIR_AI_CHAT_MODEL`. */
export const HAIR_AI_CHAT_MODEL = 'claude-haiku-5-5';

export type HairAiRequest = Omit<Anthropic.Beta.MessageCreateParamsNonStreaming, 'model' | 'betas' | 'fallbacks'>;

/** The language model behind the salon AI features (a fake in tests). */
export interface HairAiModel {
  readonly name: string;
  isConfigured(): boolean;
  create(request: HairAiRequest): Promise<Anthropic.Beta.BetaMessage>;
}

/** Stand-in while `ANTHROPIC_API_KEY` is missing: the endpoints answer "AI not configured". */
export class DisabledHairAiModel implements HairAiModel {
  readonly name = 'none';

  isConfigured(): boolean {
    return false;
  }

  async create(): Promise<Anthropic.Beta.BetaMessage> {
    throw new Error('AI is not configured.');
  }
}

/** Claude API. A policy decline is retried on a fallback model inside the same call. */
export class ClaudeHairAiModel implements HairAiModel {
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    readonly name: string = HAIR_AI_DEFAULT_MODEL,
  ) {
    this.client = new Anthropic({ apiKey, maxRetries: 2, timeout: 60_000 });
  }

  isConfigured(): boolean {
    return true;
  }

  create(request: HairAiRequest): Promise<Anthropic.Beta.BetaMessage> {
    // Haiku has no server-side refusal fallback; the other models retry a decline on a fallback model.
    if (this.name.startsWith('claude-haiku')) {
      return this.client.beta.messages.create({ ...request, model: this.name });
    }
    return this.client.beta.messages.create({
      ...request,
      model: this.name,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
  }
}

/** `ANTHROPIC_API_KEY` (Worker secret) turns the features on; `HAIR_AI_MODEL` picks the model. */
export function hairAiModelFromEnv(env: NodeJS.ProcessEnv = process.env, kind: 'default' | 'chat' = 'default'): HairAiModel {
  const key = env['ANTHROPIC_API_KEY']?.trim();
  if (!key) return new DisabledHairAiModel();
  const name =
    kind === 'chat'
      ? env['HAIR_AI_CHAT_MODEL']?.trim() || HAIR_AI_CHAT_MODEL
      : env['HAIR_AI_MODEL']?.trim() || HAIR_AI_DEFAULT_MODEL;
  return new ClaudeHairAiModel(key, name);
}
