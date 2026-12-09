import { Injectable, Logger } from '@nestjs/common';
import { MailService, dietAppUrl } from '../../shared/mail/mail.service';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { IdentityRepository } from '../identity/identity.repository';
import { TenantService } from '../tenant/tenant.service';
import { DietBooking, DietOrder, DietSite } from './diet-engage.types';
import { DietChannel } from './diet.types';

const CHANNEL_LABELS: Record<DietChannel, string> = {
  clinic: 'Klinikte',
  video: 'Görüntülü görüşme',
  phone: 'Telefon',
  message: 'Mesaj',
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function tl(amount: number): string {
  return `${amount.toLocaleString('tr-TR')} ₺`;
}

function dateLabel(date: string, time?: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  const day = d.toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  return time ? `${day} ${time}` : day;
}

/**
 * E-mail notices of the clinic website: the clinic hears about new bookings and orders, the
 * visitor hears when the clinic confirms or rejects a booking or confirms a payment. Sending is
 * best effort: a mail failure never fails the request that triggered it.
 */
@Injectable()
export class DietNotifyService {
  private readonly logger = new Logger(DietNotifyService.name);

  constructor(
    private readonly mail: MailService,
    private readonly tenant: TenantContext,
    private readonly tenants: TenantService,
    private readonly users: IdentityRepository,
  ) {}

  /** The site's contact e-mail, else the clinic owner's account e-mail. */
  async clinicEmail(site: DietSite): Promise<string | null> {
    if (EMAIL.test(site.email?.trim() ?? '')) return site.email.trim();
    try {
      const tenant = await this.tenants.getById(this.tenant.getTenantId());
      const owner = tenant?.ownerUid ? await this.users.findByUid(tenant.ownerUid) : null;
      return owner?.email && EMAIL.test(owner.email) ? owner.email : null;
    } catch (error) {
      this.logger.warn(`Klinik e-postası bulunamadı: ${(error as Error).message}`);
      return null;
    }
  }

  async bookingReceived(site: DietSite, booking: DietBooking): Promise<void> {
    const to = await this.clinicEmail(site);
    if (!to) return;
    await this.mail.sendDietNotice(to, {
      clinicName: site.title,
      subject: `Yeni online randevu talebi: ${booking.name} · ${dateLabel(booking.date, booking.time)}`,
      heading: 'Yeni online randevu talebi',
      intro: 'Klinik web sitenizden bir randevu talebi geldi. Panelden onaylayın ya da reddedin; kişiye e-posta ile bilgi verilir.',
      rows: [
        ['Ad soyad', booking.name],
        ['Telefon', booking.phone],
        ['E-posta', booking.email],
        ['Tarih', dateLabel(booking.date, booking.time)],
        ['Görüşme', `${CHANNEL_LABELS[booking.channel]} · ${booking.durationMin} dk`],
        ['Hizmet', booking.serviceTitle],
        ['Not', booking.note],
      ],
      ctaUrl: `${dietAppUrl()}/site`,
      ctaLabel: 'Panelde aç',
    });
  }

  async bookingDecided(site: DietSite, booking: Pick<DietBooking, 'name' | 'email' | 'date' | 'time' | 'channel' | 'durationMin' | 'serviceTitle' | 'status'>): Promise<void> {
    if (!EMAIL.test(booking.email ?? '') || (booking.status !== 'confirmed' && booking.status !== 'rejected')) return;
    const confirmed = booking.status === 'confirmed';
    await this.mail.sendDietNotice(booking.email, {
      clinicName: site.title,
      subject: confirmed
        ? `Randevunuz onaylandı: ${dateLabel(booking.date, booking.time)}`
        : `Randevu talebiniz hakkında: ${site.title}`,
      heading: confirmed ? `${booking.name}, randevunuz onaylandı` : `${booking.name}, randevu talebiniz onaylanamadı`,
      intro: confirmed
        ? `${site.title} randevunuzu onayladı. Görüşmeden önce aklınıza takılanları not alabilirsiniz.`
        : `${site.title} seçtiğiniz saati onaylayamadı. Başka bir saat için yeniden talep oluşturabilir ya da klinikle iletişime geçebilirsiniz.`,
      rows: [
        ['Tarih', dateLabel(booking.date, booking.time)],
        ['Görüşme', `${CHANNEL_LABELS[booking.channel]} · ${booking.durationMin} dk`],
        ['Hizmet', booking.serviceTitle],
        ['Adres', confirmed && booking.channel === 'clinic' ? [site.address, site.city].filter(Boolean).join(', ') : ''],
        ['Telefon', site.phone],
      ],
      ctaUrl: site.slug ? `${dietAppUrl()}/k/${site.slug}${confirmed ? '' : '#randevu'}` : null,
      ctaLabel: confirmed ? 'Klinik sayfası' : 'Yeni saat seç',
    });
  }

  async orderReceived(site: DietSite, order: DietOrder): Promise<void> {
    const to = await this.clinicEmail(site);
    if (!to) return;
    await this.mail.sendDietNotice(to, {
      clinicName: site.title,
      subject: `Yeni sipariş ${order.code}: ${order.title} · ${tl(order.amountTl)}`,
      heading: 'Klinik sitenizden yeni sipariş',
      intro: 'Alıcı ödemeyi havale/EFT ile, açıklamaya sipariş kodunu yazarak yapacak. Ödeme hesabınıza geçince panelden "Ödeme geldi" deyin.',
      rows: [
        ['Sipariş kodu', order.code],
        ['Ürün', order.title],
        ['Tutar', tl(order.amountTl)],
        ['Alıcı', order.buyerName],
        ['Telefon', order.phone],
        ['E-posta', order.email],
        ['Hediye edilen', order.recipientName],
        ['Mesaj', order.message],
      ],
      ctaUrl: `${dietAppUrl()}/site`,
      ctaLabel: 'Panelde aç',
    });
  }

  async cardPaymentReceived(site: DietSite, order: DietOrder): Promise<void> {
    const to = await this.clinicEmail(site);
    if (!to) return;
    await this.mail.sendDietNotice(to, {
      clinicName: site.title,
      subject: `Kartla ödeme alındı ${order.code}: ${order.title} · ${tl(order.amountTl)}`,
      heading: 'Klinik sitenizden kartla ödeme alındı',
      intro: order.voucherCode
        ? `Hediye çeki otomatik oluşturuldu ve alıcıya e-postayla gönderildi: ${order.voucherCode}.`
        : 'Sipariş ödendi olarak işaretlendi. Danışanla iletişime geçip randevusunu planlayın.',
      rows: [
        ['Sipariş kodu', order.code],
        ['Ürün', order.title],
        ['Tutar', tl(order.amountTl)],
        ['Alıcı', order.buyerName],
        ['Telefon', order.phone],
        ['E-posta', order.email],
      ],
      ctaUrl: `${dietAppUrl()}/site`,
      ctaLabel: 'Panelde aç',
    });
  }

  /** Buyer's copy of the payment instructions. */
  async orderInstructions(site: DietSite, order: DietOrder): Promise<void> {
    if (!EMAIL.test(order.email ?? '')) return;
    await this.mail.sendDietNotice(order.email, {
      clinicName: site.title,
      subject: `Siparişiniz alındı: ${order.code}`,
      heading: 'Siparişiniz alındı',
      intro: `Ödemeyi aşağıdaki hesaba havale/EFT ile yapın ve açıklamaya ${order.code} yazın. Ödeme onaylanınca size e-posta göndereceğiz.`,
      rows: [
        ['Ürün', order.title],
        ['Tutar', tl(order.amountTl)],
        ['IBAN', site.iban],
        ['Banka', site.bankName],
        ['Alıcı', site.accountHolder],
        ['Açıklama', order.code],
      ],
    });
  }

  async orderPaid(site: DietSite, order: DietOrder): Promise<void> {
    if (!EMAIL.test(order.email ?? '')) return;
    const voucher = order.kind === 'voucher' && order.voucherCode;
    await this.mail.sendDietNotice(order.email, {
      clinicName: site.title,
      subject: voucher ? `Hediye çekiniz hazır: ${order.voucherCode}` : `Ödemeniz alındı: ${order.title}`,
      heading: voucher ? 'Hediye çekiniz hazır 🎁' : 'Ödemeniz alındı',
      intro: voucher
        ? `${order.recipientName || 'Sevdiğiniz kişi'} bu kodla ${site.title} kliniğinde ${tl(order.amountTl)} tutarında hizmet alabilir. Kodu randevu sırasında kliniğe söylemesi yeterli.`
        : `${site.title} ödemenizi onayladı. Klinik randevunuzu planlamak için sizinle iletişime geçecek.`,
      rows: [
        ['Sipariş kodu', order.code],
        ['Ürün', order.title],
        ['Tutar', tl(order.amountTl)],
        ['Hediye çeki kodu', voucher ? order.voucherCode! : ''],
        ['Mesajınız', voucher ? order.message : ''],
      ],
      ctaUrl: site.slug ? `${dietAppUrl()}/k/${site.slug}${voucher ? '' : '#randevu'}` : null,
      ctaLabel: voucher ? 'Klinik sayfası' : 'Randevu al',
    });
  }
}
