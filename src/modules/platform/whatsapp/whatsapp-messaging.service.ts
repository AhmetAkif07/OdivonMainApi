import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { opsId } from '../../../shared/ops-db/ops-db';
import { platformAccessToken } from './whatsapp.config';
import { WhatsappGraphClient, WhatsappGraphError } from './whatsapp-graph.client';
import { WaNumber, WhatsappRepository } from './whatsapp.repository';
import { openToken } from './whatsapp-token-vault';

export interface SendResult {
  ok: boolean;
  /** Local id (wa_messages.id); status webhooks update this row. */
  id: string;
  wamid: string | null;
  errorCode: number | null;
  error: string | null;
  /** The request can be repeated later (rate limit, timeout). */
  retryable: boolean;
}

/** WhatsApp texts are at most 4096 characters. */
const TEXT_LIMIT = 4096;

/**
 * Sending through a connected number. The token comes from the number's account: a customer's own
 * business token (decrypted per send), or Odivon's system user token for 'platform' accounts and
 * numbers linked by id only. Every attempt is recorded in wa_messages.
 */
@Injectable()
export class WhatsappMessagingService {
  private readonly logger = new Logger(WhatsappMessagingService.name);

  constructor(
    private readonly repo: WhatsappRepository,
    private readonly graph: WhatsappGraphClient,
  ) {}

  async tokenFor(number: WaNumber): Promise<string> {
    if (number.wabaId) {
      const account = await this.repo.findAccount(number.wabaId);
      if (account?.kind === 'customer') {
        if (!account.tokenEnc || account.status !== 'active') {
          throw new ServiceUnavailableException('WhatsApp hesabının bağlantısı yenilenmeli.');
        }
        return openToken(account.tokenEnc);
      }
    }
    const token = platformAccessToken();
    if (!token) throw new ServiceUnavailableException('WhatsApp bağlantısı yapılandırılmadı.');
    return token;
  }

  /** Free-form text: only inside the 24-hour window that the recipient's last message opened. */
  async sendText(input: {
    phoneNumberId: string;
    to: string;
    body: string;
    product?: string | null;
    replyTo?: string;
  }): Promise<SendResult> {
    const number = await this.repo.findNumber(input.phoneNumberId);
    if (!number) throw new NotFoundException('WhatsApp numarası bağlı değil.');
    const payload: Record<string, unknown> = {
      to: input.to,
      type: 'text',
      text: { body: input.body.slice(0, TEXT_LIMIT) },
    };
    if (input.replyTo) payload['context'] = { message_id: input.replyTo };
    return this.send(number, payload, { kind: 'text', product: input.product ?? number.inboundProduct, to: input.to });
  }

  private async send(
    number: WaNumber,
    payload: Record<string, unknown>,
    meta: { kind: string; product: string | null; to: string; templateName?: string },
  ): Promise<SendResult> {
    const id = opsId();
    const createdAt = new Date().toISOString();
    const base = {
      id,
      tenantId: number.tenantId,
      product: meta.product,
      phoneNumberId: number.phoneNumberId,
      recipient: meta.to,
      kind: meta.kind,
      templateName: meta.templateName ?? null,
      createdAt,
    };
    try {
      const token = await this.tokenFor(number);
      const sent = await this.graph.sendMessage(number.phoneNumberId, token, {
        ...payload,
        biz_opaque_callback_data: id,
      });
      await this.repo.insertMessage({ ...base, wamid: sent.wamid, status: 'accepted' });
      return { ok: true, id, wamid: sent.wamid, errorCode: null, error: null, retryable: false };
    } catch (error) {
      const graphError = error instanceof WhatsappGraphError ? error : null;
      const message = graphError ? graphError.details ?? graphError.message : (error as Error).message;
      this.logger.warn(`WhatsApp gönderimi başarısız (${number.phoneNumberId}): ${graphError?.code ?? '-'} ${message}`);
      await this.repo
        .insertMessage({ ...base, wamid: null, status: 'error', errorCode: graphError?.code ?? null, errorDetail: message.slice(0, 500) })
        .catch(() => undefined);
      return {
        ok: false,
        id,
        wamid: null,
        errorCode: graphError?.code ?? null,
        error: message,
        retryable: graphError?.retryable ?? false,
      };
    }
  }
}
