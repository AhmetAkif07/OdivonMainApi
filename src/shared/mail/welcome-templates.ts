import { ProductModule } from '../authorization/constants';

/** Modules whose owner welcome mail is built here; gym keeps its own `sendWelcomeGymOwner`. */
export type WelcomeModule = Exclude<ProductModule, 'gym'>;

interface ModuleWelcomeContent {
  brand: string;
  badge: string;
  heading: string;
  /** Fallback salutation when the owner gave no name. */
  recipientFallback: string;
  /** "…<tenant> <tenantNoun> için <brand> hesabınız…" */
  tenantNoun: string;
  tenantLabel: string;
  steps: Array<{ title: string; text: string }>;
}

export const MODULE_WELCOME_CONTENT: Record<WelcomeModule, ModuleWelcomeContent> = {
  vet: {
    brand: 'Odivon Vet',
    badge: 'VETERİNER KLİNİK YÖNETİM PLATFORMU',
    heading: 'Aramıza Hoş Geldiniz! 🐾',
    recipientFallback: 'Klinik Yöneticisi',
    tenantNoun: 'kliniğiniz',
    tenantLabel: 'Klinik Adı',
    steps: [
      { title: 'Klinik ve Tanımlar', text: 'Şubenizi, kasalarınızı ve hizmet tanımlarınızı oluşturun.' },
      { title: 'Müşteri ve Hasta Kayıtları', text: 'Hasta sahiplerini ve hastalarınızı ekleyip muayene geçmişini tek yerde tutun.' },
      { title: 'Randevu Takvimi', text: 'Randevularınızı planlayın, muayene ve tahsilatı aynı akışta tamamlayın.' },
    ],
  },
  farm: {
    brand: 'OdivonFARM',
    badge: 'ÇİFTLİK YÖNETİM PLATFORMU',
    heading: 'Aramıza Hoş Geldiniz! 🐄',
    recipientFallback: 'Çiftlik Yöneticisi',
    tenantNoun: 'çiftliğiniz',
    tenantLabel: 'Çiftlik Adı',
    steps: [
      { title: 'Çiftlik Ayarları', text: 'Çiftlik bilgilerinizi ve iletişim ayarlarınızı tamamlayın.' },
      { title: 'Hayvan Kayıtları', text: 'Sürünüzü sisteme ekleyip kayıtlarını tek yerden takip edin.' },
      { title: 'Ekip Üyeleri', text: 'Veteriner, saha ve muhasebe ekibinizi rolleriyle birlikte davet edin.' },
    ],
  },
  spa: {
    brand: 'OdivonSPA',
    badge: 'SPA & WELLNESS YÖNETİM PLATFORMU',
    heading: 'Aramıza Hoş Geldiniz! 🌿',
    recipientFallback: 'Spa Yöneticisi',
    tenantNoun: 'spa merkeziniz',
    tenantLabel: 'İşletme Adı',
    steps: [
      { title: 'Hizmet Kataloğu', text: 'Masaj, bakım ve diğer hizmetlerinizi süre ve fiyatlarıyla tanımlayın.' },
      { title: 'Ekip', text: 'Resepsiyon ve terapist ekibinizi davet edip yetkilerini belirleyin.' },
      { title: 'Randevu ve Paketler', text: 'Randevuları planlayın, paket satışlarını ve kasayı tek ekrandan yönetin.' },
    ],
  },
  hair: {
    brand: 'OdivonPro Hair',
    badge: 'KUAFÖR SALON YÖNETİM PLATFORMU',
    heading: 'Aramıza Hoş Geldiniz! ✂️',
    recipientFallback: 'Salon Yöneticisi',
    tenantNoun: 'salonunuz',
    tenantLabel: 'Salon Adı',
    steps: [
      { title: 'Hizmet Kataloğu', text: 'Kesim, boya ve bakım hizmetlerinizi süre ve fiyatlarıyla tanımlayın.' },
      { title: 'Ekip ve Çalışma Saatleri', text: 'Personelinizi ekleyip çalışma saatlerini belirleyin.' },
      { title: 'Online Randevu', text: 'Randevu sayfanızı müşterilerinizle paylaşın, takviminiz kendiliğinden dolsun.' },
    ],
  },
  beauty: {
    brand: 'Odivon Beauty',
    badge: 'GÜZELLİK MERKEZİ YÖNETİM PLATFORMU',
    heading: 'Aramıza Hoş Geldiniz! 💆‍♀️',
    recipientFallback: 'Merkez Yöneticisi',
    tenantNoun: 'güzellik merkeziniz',
    tenantLabel: 'Merkez Adı',
    steps: [
      { title: 'Kurulum', text: 'Merkezinizin temel bilgilerini girerek kurulumu tamamlayın.' },
      { title: 'Hizmetler ve Kaynaklar', text: 'Hizmetlerinizi, uzmanlarınızı ve odalarınızı tanımlayın.' },
      { title: 'Randevu ve Tahsilat', text: 'Randevuları planlayın, ödemeleri ve raporları tek yerden takip edin.' },
    ],
  },
  apm: {
    brand: 'Odivon APM',
    badge: 'RANDEVU YÖNETİM PLATFORMU',
    heading: 'Aramıza Hoş Geldiniz! 📅',
    recipientFallback: 'İşletme Yöneticisi',
    tenantNoun: 'işletmeniz',
    tenantLabel: 'İşletme Adı',
    steps: [
      { title: 'İlk Randevu', text: 'İlk randevunuzu oluşturarak takviminizi kullanmaya başlayın.' },
      { title: 'Takvim Takibi', text: 'Günlük ve haftalık randevularınızı tek ekrandan izleyin.' },
      { title: 'Paketler', text: 'Deneme süreniz bitmeden size uygun paketi abonelik sayfasından seçin.' },
    ],
  },
  rentacar: {
    brand: 'Odivon Rent A Car',
    badge: 'OTO KİRALAMA VE FİLO YÖNETİM PLATFORMU',
    heading: 'Filonuz Dijitalleşmeye Hazır! 🚘',
    recipientFallback: 'Filo Yöneticisi',
    tenantNoun: 'işletmeniz',
    tenantLabel: 'Firma Adı',
    steps: [
      { title: 'Şube ve Filo', text: 'İlk şubenizi ve kiralanabilir araçlarınızı tanımlayın.' },
      { title: 'Tarifeler', text: 'Sezon, süre ve araç sınıfına göre fiyatlarınızı oluşturun.' },
      { title: 'Rezervasyon', text: 'Operasyon çizelgesinden ilk rezervasyonunuzu planlayın.' },
    ],
  },
  drivingschool: {
    brand: 'Odivon Driving School',
    badge: 'SÜRÜCÜ KURSU YÖNETİM PLATFORMU',
    heading: 'Kursunuz Dijitalleşmeye Hazır! 🚗',
    recipientFallback: 'Kurs Yöneticisi',
    tenantNoun: 'sürücü kursunuz',
    tenantLabel: 'Kurs Adı',
    steps: [
      { title: 'Kursiyerler', text: 'İlk kursiyerinizi kaydedip belge durumunu takip edin.' },
      { title: 'Eğitmen ve Araçlar', text: 'Eğitmenlerinizi ve eğitim araçlarınızı tanımlayın.' },
      { title: 'Ders Planı', text: 'Çakışmasız direksiyon dersleri planlayın.' },
    ],
  },
  parking: {
    brand: 'OdivonPark',
    badge: 'AKILLI OTOPARK YÖNETİM PLATFORMU',
    heading: 'Otoparkınız Dijitalleşmeye Hazır! 🅿️',
    recipientFallback: 'Otopark Yöneticisi',
    tenantNoun: 'otopark işletmeniz',
    tenantLabel: 'İşletme Adı',
    steps: [
      { title: 'Tesis ve Alanlar', text: 'İlk tesisinizi, bölgelerinizi ve kapasitenizi tanımlayın.' },
      { title: 'Tarifeler', text: 'Ücretsiz süreyi ve park ücret bantlarını oluşturun.' },
      { title: 'Canlı Operasyon', text: 'Giriş, tahsilat ve çıkış akışını tek ekrandan yönetin.' },
    ],
  },
  fgas: complianceWelcome('OdivonF-Gas', 'F-GAS UYUMLULUK PLATFORMU'),
  'machine-ce': complianceWelcome('OdivonMachineCE', 'MAKİNE CE UYUMLULUK PLATFORMU'),
  'food-label': complianceWelcome('OdivonFoodLabel', 'GIDA ETİKETİ UYUMLULUK PLATFORMU'),
  'product-safe': complianceWelcome('OdivonProductSafe', 'ÜRÜN GÜVENLİĞİ PLATFORMU'),
  'fire-safe': complianceWelcome('OdivonFireSafe', 'YANGIN GÜVENLİĞİ PLATFORMU'),
  'pay-fair': complianceWelcome('OdivonPayFair', 'ÜCRET ŞEFFAFLIĞI PLATFORMU'),
  'cargo-docs': complianceWelcome('OdivonCargoDocs', 'KARGO BELGE YÖNETİM PLATFORMU'),
  kids: complianceWelcome('OdivonKids', 'ÇOCUK ÜRÜNLERİ GÜVENLİĞİ PLATFORMU'),
  'cyber-ready': complianceWelcome('OdivonCyberReady', 'SİBER HAZIRLIK PLATFORMU'),
  diet: complianceWelcome('OdivonDiet', 'BESLENME YÖNETİM PLATFORMU'),
};

function complianceWelcome(brand: string, badge: string): ModuleWelcomeContent {
  return {
    brand,
    badge,
    heading: 'Uyum çalışma alanınız hazır! ✅',
    recipientFallback: 'İşletme Yöneticisi',
    tenantNoun: 'işletmeniz',
    tenantLabel: 'İşletme Adı',
    steps: [
      { title: 'Ekip', text: 'Kullanıcıları davet edip rol ve izinlerini belirleyin.' },
      { title: 'İlk Kayıt', text: 'İlk operasyon veya uyum kaydınızı oluşturun.' },
      { title: 'Kanıt ve Takip', text: 'Görevleri, kanıtları ve yaklaşan tarihleri tek yerden izleyin.' },
    ],
  };
}

export interface ModuleWelcomeInput {
  module: WelcomeModule;
  to: string;
  displayName?: string | null;
  tenantName: string;
  /** Shown as a "free trial" row when the sign-up flow starts one. */
  trialDays?: number | null;
  /** Panel address for the CTA button; the button is left out without one. */
  loginUrl?: string | null;
}

/** User-supplied values (names, tenant name, e-mail) must pass through this before entering the HTML. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHttpUrl(value?: string | null): string | null {
  const url = value?.trim();
  return url && /^https?:\/\//i.test(url) ? url : null;
}

export function buildModuleWelcomeEmail(input: ModuleWelcomeInput): { brand: string; subject: string; html: string } {
  const content = MODULE_WELCOME_CONTENT[input.module];
  const brand = content.brand;
  const rawTenantName = input.tenantName.replace(/[\r\n]+/g, ' ').trim();
  const recipientName = escapeHtml(input.displayName?.trim() || content.recipientFallback);
  const tenantName = escapeHtml(rawTenantName);
  const email = escapeHtml(input.to);
  const loginUrl = safeHttpUrl(input.loginUrl);
  const trialDays = input.trialDays && input.trialDays > 0 ? Math.floor(input.trialDays) : null;

  const subject = `${brand} Ailesine Hoş Geldiniz! 🚀 (${rawTenantName})`;

  const trialSentence = trialDays
    ? ` ${trialDays} günlük tam sürüm ücretsiz deneme süreniz an itibarıyla başladı!`
    : '';

  const trialRow = trialDays
    ? `
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Deneme Süresi:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #10b981; text-align: right;">${trialDays} Gün (Kredi Kartı Gerekmez)</td>
                      </tr>`
    : '';

  const stepsHtml = content.steps
    .map(
      (step) =>
        `                <li><strong style="color: #cbd5e1;">${step.title}:</strong> ${step.text}</li>`,
    )
    .join('\n');

  const ctaHtml = loginUrl
    ? `
              <!-- CTA Button -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-bottom: 28px;">
                <tr>
                  <td align="center">
                    <a href="${escapeHtml(loginUrl)}" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%); color: #ffffff; font-size: 14px; font-weight: 800; text-decoration: none; padding: 14px 36px; border-radius: 12px; box-shadow: 0 10px 25px rgba(99,102,241,0.4); text-transform: uppercase; letter-spacing: 0.5px;">
                      Yönetim Paneline Giriş Yap →
                    </a>
                  </td>
                </tr>
              </table>
`
    : '';

  const html = `
<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${brand} Ailesine Hoş Geldiniz</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f8fafc;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #0b1120; padding: 40px 16px;">
    <tr>
      <td align="center">
        <!-- Container -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 600px; background-color: #0f172a; border: 1px solid #1e293b; border-radius: 24px; overflow: hidden; box-shadow: 0 20px 50px rgba(0,0,0,0.5);">

          <!-- Header Banner -->
          <tr>
            <td style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 50%, #db2777 100%); padding: 36px 32px; text-align: left;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td>
                    <div style="display: inline-block; background-color: rgba(255,255,255,0.2); padding: 6px 14px; border-radius: 20px; font-size: 11px; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; color: #ffffff; margin-bottom: 12px;">
                      ${content.badge}
                    </div>
                    <h1 style="margin: 0; font-size: 26px; font-weight: 900; color: #ffffff; letter-spacing: -0.5px; line-height: 1.2;">
                      ${content.heading}
                    </h1>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Body -->
          <tr>
            <td style="padding: 36px 32px;">
              <p style="margin: 0 0 16px; font-size: 16px; font-weight: 700; color: #f8fafc;">
                Sayın ${recipientName},
              </p>
              <p style="margin: 0 0 24px; font-size: 14px; color: #94a3b8; line-height: 1.6;">
                <strong style="color: #6366f1;">${tenantName}</strong> ${content.tenantNoun} için ${brand} hesabınız başarıyla oluşturuldu.${trialSentence}
              </p>

              <!-- Highlights Card -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #1e293b; border: 1px solid #334155; border-radius: 16px; margin-bottom: 28px; padding: 20px;">
                <tr>
                  <td>
                    <div style="font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; color: #818cf8; margin-bottom: 12px;">
                      HESAP DETAYLARI
                    </div>
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size: 13px; color: #cbd5e1;">
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">${content.tenantLabel}:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #ffffff; text-align: right;">${tenantName}</td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Yönetici E-posta:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #ffffff; text-align: right;">${email}</td>
                      </tr>${trialRow}
                    </table>
                  </td>
                </tr>
              </table>

              <!-- Steps Guide -->
              <div style="font-size: 13px; font-weight: 700; color: #f8fafc; margin-bottom: 12px;">
                Hemen Başlamak İçin 3 Kolay Adım:
              </div>
              <ul style="margin: 0 0 28px; padding-left: 20px; font-size: 13px; color: #94a3b8; line-height: 1.8;">
${stepsHtml}
              </ul>
${ctaHtml}
              <p style="margin: 0; font-size: 12px; color: #64748b; line-height: 1.5; text-align: center;">
                Herhangi bir sorunuz olursa <a href="mailto:info@odivon.com" style="color: #818cf8; text-decoration: underline;">info@odivon.com</a> üzerinden bize 7/24 ulaşabilirsiniz.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #090d16; padding: 24px 32px; border-top: 1px solid #1e293b; text-align: center;">
              <p style="margin: 0 0 6px; font-size: 11px; font-weight: 700; color: #94a3b8;">
                © ${new Date().getFullYear()} ${brand} · Tüm Hakları Saklıdır.
              </p>
              <p style="margin: 0; font-size: 10px; color: #475569;">
                Bu e-posta ${brand} hesabınız oluşturulduğu için otomatik olarak gönderilmiştir.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`.trim();

  return { brand, subject, html };
}

export interface StaffInviteInput {
  to: string;
  displayName?: string | null;
  tenantName: string;
  module: WelcomeModule;
  /** Single-use link of `PasswordLinkService`; following it sets the first password and verifies the e-mail. */
  setPasswordLink: string;
  loginUrl: string | null;
}

/** Invitation for a staff member the salon added: they set their own password through the link. */
export function buildStaffInviteEmail(input: StaffInviteInput): { brand: string; subject: string; html: string } {
  const brand = MODULE_WELCOME_CONTENT[input.module].brand;
  const rawTenantName = input.tenantName.trim() || brand;
  const tenantName = escapeHtml(rawTenantName);
  const name = escapeHtml(input.displayName?.trim() || 'Merhaba');
  const email = escapeHtml(input.to);
  const link = escapeHtml(input.setPasswordLink);
  const loginUrl = safeHttpUrl(input.loginUrl);
  const subject = `${rawTenantName} sizi ${brand} paneline davet etti`;
  const loginLine = loginUrl
    ? `<p style="margin: 16px 0 0; color: #94a3b8; font-size: 13px; line-height: 1.6;">Şifrenizi belirledikten sonra <a href="${escapeHtml(loginUrl)}" style="color: #a5b4fc;">${escapeHtml(loginUrl)}</a> adresinden giriş yapabilirsiniz.</p>`
    : '';
  const html = `
<!DOCTYPE html>
<html lang="tr">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(subject)}</title></head>
<body style="margin: 0; padding: 0; background: #0b1120; font-family: Arial, Helvetica, sans-serif; color: #f8fafc;">
  <div style="padding: 32px 16px;">
    <div style="max-width: 520px; margin: 0 auto; background: #0f172a; border: 1px solid #334155; border-radius: 24px; padding: 32px;">
      <div style="font-size: 12px; color: #a5b4fc; font-weight: 800; letter-spacing: .08em;">${escapeHtml(brand.toUpperCase())}</div>
      <h1 style="font-size: 22px; margin: 16px 0 12px;">${name}, ekibe hoş geldiniz!</h1>
      <p style="margin: 0; color: #cbd5e1; font-size: 14px; line-height: 1.6;"><strong>${tenantName}</strong> sizin için bir ${escapeHtml(brand)} hesabı açtı. Hesabınızı kullanmaya başlamak için aşağıdaki butona tıklayıp şifrenizi belirleyin.</p>
      <p style="margin: 12px 0 0; color: #94a3b8; font-size: 13px;">Giriş e-postanız: <strong style="color: #e2e8f0;">${email}</strong></p>
      <div style="text-align: center; margin: 28px 0 8px;">
        <a href="${link}" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%); color: #ffffff; font-size: 14px; font-weight: 800; text-decoration: none; padding: 14px 36px; border-radius: 12px;">Şifremi belirle</a>
      </div>
      ${loginLine}
      <p style="margin: 16px 0 0; color: #64748b; font-size: 12px; line-height: 1.6;">Bağlantı bir süre sonra geçersiz olur. Süresi dolarsa giriş ekranındaki "Şifremi unuttum" ile yeni bağlantı isteyebilirsiniz. Bu daveti beklemiyorsanız e-postayı yok sayabilirsiniz.</p>
    </div>
  </div>
</body>
</html>`;
  return { brand, subject, html };
}

export interface DietPortalInviteInput {
  to: string;
  displayName?: string | null;
  tenantName: string;
  /** Name of the dietitian who follows the client, shown in the greeting. */
  dietitianName?: string | null;
  /** Single-use link of `PasswordLinkService`; following it sets the first password. */
  setPasswordLink: string;
  loginUrl: string | null;
}

/** Invitation for an OdivonDiet client to the member portal (plan, measurements, messages). */
export function buildDietPortalInviteEmail(input: DietPortalInviteInput): { brand: string; subject: string; html: string } {
  const brand = 'OdivonDiet';
  const rawTenantName = input.tenantName.trim() || brand;
  const tenantName = escapeHtml(rawTenantName);
  const name = escapeHtml(input.displayName?.trim() || 'Merhaba');
  const dietitian = input.dietitianName?.trim() ? escapeHtml(input.dietitianName.trim()) : tenantName;
  const email = escapeHtml(input.to);
  const link = escapeHtml(input.setPasswordLink);
  const loginUrl = safeHttpUrl(input.loginUrl);
  const subject = `${rawTenantName} sizi OdivonDiet danışan portalına davet etti`;
  const loginLine = loginUrl
    ? `<p style="margin: 16px 0 0; color: #475467; font-size: 13px; line-height: 1.6;">Şifrenizi belirledikten sonra <a href="${escapeHtml(loginUrl)}" style="color: #6d4dff;">${escapeHtml(loginUrl)}</a> adresinden veya OdivonDiet mobil uygulamasından giriş yapabilirsiniz.</p>`
    : '';
  const html = `
<!DOCTYPE html>
<html lang="tr">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(subject)}</title></head>
<body style="margin: 0; padding: 0; background: #f4f3ff; font-family: Arial, Helvetica, sans-serif; color: #101828;">
  <div style="padding: 32px 16px;">
    <div style="max-width: 520px; margin: 0 auto; background: #ffffff; border: 1px solid #e4e7ec; border-radius: 24px; padding: 32px;">
      <div style="font-size: 12px; color: #6d4dff; font-weight: 800; letter-spacing: .08em;">ODIVONDIET · DANIŞAN PORTALI</div>
      <h1 style="font-size: 22px; margin: 16px 0 12px;">${name}, portalınız hazır!</h1>
      <p style="margin: 0; color: #344054; font-size: 14px; line-height: 1.6;"><strong>${dietitian}</strong> sizin için bir danışan hesabı açtı. Beslenme planınızı, ölçümlerinizi ve görevlerinizi buradan takip edebilir, diyetisyeninize doğrudan mesaj yazabilirsiniz.</p>
      <p style="margin: 12px 0 0; color: #475467; font-size: 13px;">Giriş e-postanız: <strong style="color: #101828;">${email}</strong></p>
      <div style="text-align: center; margin: 28px 0 8px;">
        <a href="${link}" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #7c5cff 0%, #917aff 100%); color: #ffffff; font-size: 14px; font-weight: 800; text-decoration: none; padding: 14px 36px; border-radius: 12px;">Şifremi belirle</a>
      </div>
      ${loginLine}
      <p style="margin: 16px 0 0; color: #98a2b3; font-size: 12px; line-height: 1.6;">Bağlantı bir süre sonra geçersiz olur. Süresi dolarsa giriş ekranındaki "Şifremi unuttum" ile yeni bağlantı isteyebilir ya da diyetisyeninizden daveti yeniden göndermesini isteyebilirsiniz. Bu daveti beklemiyorsanız e-postayı yok sayabilirsiniz.</p>
    </div>
  </div>
</body>
</html>`;
  return { brand, subject, html };
}

export interface VetPortalInviteInput {
  to: string;
  displayName?: string | null;
  clinicName: string;
  /** Firebase password reset link; following it sets the first password. */
  setPasswordLink: string;
}

/** Invitation for a clinic's customer to the OdivonVet mobile app (pets, vaccines, appointments). */
export function buildVetPortalInviteEmail(input: VetPortalInviteInput): { brand: string; subject: string; html: string } {
  const brand = 'OdivonVet';
  const rawClinicName = input.clinicName.trim() || brand;
  const clinicName = escapeHtml(rawClinicName);
  const name = escapeHtml(input.displayName?.trim() || 'Merhaba');
  const email = escapeHtml(input.to);
  const link = escapeHtml(input.setPasswordLink);
  const subject = `${rawClinicName} sizi OdivonVet uygulamasına davet etti`;
  const html = `
<!DOCTYPE html>
<html lang="tr">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(subject)}</title></head>
<body style="margin: 0; padding: 0; background: #eef2ff; font-family: Arial, Helvetica, sans-serif; color: #101828;">
  <div style="padding: 32px 16px;">
    <div style="max-width: 520px; margin: 0 auto; background: #ffffff; border: 1px solid #e4e7ec; border-radius: 24px; padding: 32px;">
      <div style="font-size: 12px; color: #4f46e5; font-weight: 800; letter-spacing: .08em;">ODIVONVET</div>
      <h1 style="font-size: 22px; margin: 16px 0 12px;">${name}, hesabınız hazır!</h1>
      <p style="margin: 0; color: #344054; font-size: 14px; line-height: 1.6;"><strong>${clinicName}</strong> sizin için bir hesap açtı. Dostlarınızın aşılarını, muayenelerini ve randevularını OdivonVet uygulamasından takip edebilirsiniz.</p>
      <p style="margin: 12px 0 0; color: #475467; font-size: 13px;">Giriş e-postanız: <strong style="color: #101828;">${email}</strong></p>
      <div style="text-align: center; margin: 28px 0 8px;">
        <a href="${link}" target="_blank" style="display: inline-block; background: #4f46e5; color: #ffffff; font-size: 14px; font-weight: 800; text-decoration: none; padding: 14px 36px; border-radius: 12px;">Şifremi belirle</a>
      </div>
      <p style="margin: 16px 0 0; color: #98a2b3; font-size: 12px; line-height: 1.6;">Bağlantı bir süre sonra geçersiz olur. Süresi dolarsa kliniğinizden daveti yeniden göndermesini isteyebilirsiniz. Bu daveti beklemiyorsanız e-postayı yok sayabilirsiniz.</p>
    </div>
  </div>
</body>
</html>`;
  return { brand, subject, html };
}

export interface DietNoticeInput {
  /** Shown as the eyebrow and sender name, usually the clinic's name. */
  clinicName: string;
  subject: string;
  heading: string;
  intro: string;
  rows?: ReadonlyArray<readonly [string, string]>;
  ctaUrl?: string | null;
  ctaLabel?: string;
  footer?: string;
}

/** Plain OdivonDiet notice (booking / order updates) for clinics and their clients. */
export function buildDietNoticeEmail(input: DietNoticeInput): { brand: string; subject: string; html: string } {
  const brand = input.clinicName.trim() || 'OdivonDiet';
  const rows = (input.rows ?? [])
    .filter(([, value]) => value?.trim())
    .map(
      ([label, value]) =>
        `<tr><td style="padding: 6px 12px 6px 0; color: #667085; font-size: 13px; vertical-align: top; white-space: nowrap;">${escapeHtml(label)}</td><td style="padding: 6px 0; color: #101828; font-size: 14px; font-weight: 600;">${escapeHtml(value)}</td></tr>`,
    )
    .join('');
  const cta = safeHttpUrl(input.ctaUrl ?? undefined);
  const html = `
<!DOCTYPE html>
<html lang="tr">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(input.subject)}</title></head>
<body style="margin: 0; padding: 0; background: #f4f3ff; font-family: Arial, Helvetica, sans-serif; color: #101828;">
  <div style="padding: 32px 16px;">
    <div style="max-width: 520px; margin: 0 auto; background: #ffffff; border: 1px solid #e4e7ec; border-radius: 24px; padding: 32px;">
      <div style="font-size: 12px; color: #6d4dff; font-weight: 800; letter-spacing: .08em;">${escapeHtml(brand.toLocaleUpperCase('tr-TR'))}</div>
      <h1 style="font-size: 21px; margin: 14px 0 10px;">${escapeHtml(input.heading)}</h1>
      <p style="margin: 0; color: #344054; font-size: 14px; line-height: 1.6;">${escapeHtml(input.intro)}</p>
      ${rows ? `<table role="presentation" style="margin: 18px 0 0; border-collapse: collapse;">${rows}</table>` : ''}
      ${cta ? `<div style="margin: 26px 0 4px;"><a href="${escapeHtml(cta)}" target="_blank" style="display: inline-block; background: #6d4dff; color: #ffffff; font-size: 14px; font-weight: 800; text-decoration: none; padding: 13px 28px; border-radius: 12px;">${escapeHtml(input.ctaLabel ?? 'Görüntüle')}</a></div>` : ''}
      ${input.footer ? `<p style="margin: 18px 0 0; color: #98a2b3; font-size: 12px; line-height: 1.6;">${escapeHtml(input.footer)}</p>` : ''}
    </div>
  </div>
</body>
</html>`;
  return { brand, subject: input.subject, html };
}
