import { SalesChannel, SalesOfferKind } from './sales.config';
import { SalesBodyFormat } from './sales-templates';

/**
 * Hazır satış şablonları: 5 ana ürün (GYM, Vet, Kuaför, Güzellik, Diyet) için fiyat bilgisi
 * içermeyen modern HTML broşür e-postaları ve WhatsApp / SMS mesajları. Kodda durur
 * (id `lib:<ürün>:<tür>`); panelden doğrudan kullanılabilir ya da "Kopyala ve düzenle" ile
 * özelleştirilebilir.
 *
 * Yer tutucular gönderimde lead'e göre dolar: {{isletme}}, {{ad}}, {{ilce}}, {{urun}}, {{demo_linki}}.
 */

export const LIBRARY_PREFIX = 'lib:';
export const LIBRARY_PRODUCTS = ['gym', 'vet', 'hair', 'beauty', 'diet'] as const;
export type LibraryProduct = (typeof LIBRARY_PRODUCTS)[number];

export interface LibraryTemplate {
  id: string;
  builtIn: true;
  name: string;
  description: string;
  channel: SalesChannel;
  kind: SalesOfferKind;
  product: LibraryProduct;
  subject: string;
  body: string;
  bodyFormat: SalesBodyFormat;
  ctaUrl: string | null;
  ctaLabel: string | null;
  price: { amount: number; currency: string; period: 'monthly' | 'yearly' | 'once'; discountPercent?: number } | null;
  validDays: number | null;
  pricePlan: { planId: string; cycle: 'monthly' | 'yearly' } | null;
  whatsappTemplate: null;
  active: true;
}

interface Feature {
  tag: string;
  title: string;
  text: string;
}

interface ProductPitch {
  key: LibraryProduct;
  brand: string;
  audience: string;
  color: string;
  colorDark: string;
  soft: string;
  headline: string;
  subline: string;
  pain: string;
  features: Feature[];
  benefits: string[];
  adHeadline: string;
  adSubline: string;
  waOffer: string;
  waFollowUp: string;
  smsAd: string;
  smsFollowUp: string;
  followUpEmail: string;
}

const PITCHES: ProductPitch[] = [
  {
    key: 'gym',
    brand: 'Odivon GYM',
    audience: 'spor salonları ve stüdyolar',
    color: '#10b981',
    colorDark: '#047857',
    soft: '#ecfdf5',
    headline: 'Salon operasyonunuzu tek modern panelden yönetin',
    subline: 'Üyelik, paket, grup dersi, turnike geçişi, tahsilat ve üye mobil uygulaması tek platformda.',
    pain:
      'Üyelik bitişlerini defterden veya Excel’den takip etmek, tahsilatları elle hatırlatmak ve ders doluluğunu öngörememek hem ekibe zaman kaybettirir hem de üye yenileme oranını düşürür.',
    features: [
      { tag: '01', title: 'Üye & Paket Yönetimi', text: 'Üyelik, dondurma, paket ve seans hakları otomatik düşer; yenileme zamanı önceden uyarır.' },
      { tag: '02', title: 'Ders & PT Takvimi', text: 'Grup dersleri, birebir PT seansları ve eğitmen planlaması; üyeler uygulamadan yer ayırır.' },
      { tag: '03', title: 'Üye Mobil Uygulaması', text: 'Üyeleriniz antrenman programını, paket kalanını ve ölçümlerini telefonundan izler.' },
      { tag: '04', title: 'Otomatik Hatırlatmalar', text: 'Üyelik bitişi, ders saati ve ödeme hatırlatmaları ekibiniz uğraşmadan otomatik gider.' },
      { tag: '05', title: 'Tahsilat & Kasa', text: 'Taksit, alacak, POS ve günlük kasa akışı tek ekranda şeffaf şekilde takip edilir.' },
      { tag: '06', title: 'Canlı Raporlama', text: 'Aktif üye, yenileme oranı, gelir ve ders doluluk raporlarıyla veriye dayalı karar alın.' },
    ],
    benefits: [
      'Kurulum ve mevcut üye verilerinin aktarımında birebir destek',
      'Çoklu şube ve rol bazlı personel yetkilendirmesi',
      'Bulut tabanlı mimari: web ve mobilden anlık erişim',
    ],
    adHeadline: 'Yeni dönemde daha düzenli operasyon, daha yüksek üye sadakati',
    adSubline: 'Odivon GYM ile üyelik takibi, ders planlama ve mobil deneyim tek çatı altında.',
    waOffer:
      'Merhaba {{ad}}, ben Odivon ekibinden yazıyorum. {{isletme}} için üyelik, ders programı, tahsilat ve üye mobil uygulamasını tek panelde birleştiren Odivon GYM’i kısaca göstermek isterim.\n\n10 dakikalık canlı bir demo için uygun olduğunuz bir saat var mı?',
    waFollowUp:
      'Merhaba {{ad}}, geçen gün Odivon GYM hakkında yazmıştım. Üyelik yenileme takibi veya ders/tahsilat tarafında en çok zaman alan süreç hangisi? Sadece o kısmı 10 dakikada canlı gösterebilirim.',
    smsAd: '{{isletme}}: Üyelik, ders takvimi, tahsilat ve üye mobil uygulaması tek panelde. Odivon GYM canlı demo: odivon.com',
    smsFollowUp: 'Merhaba {{ad}}, {{isletme}} için Odivon GYM canlı demo planlamak isterseniz bize yanıt verebilirsiniz. odivon.com',
    followUpEmail:
      'Merhaba {{ad}},\n\nGeçen hafta {{isletme}} için paylaştığımız Odivon GYM tanıtımını inceleme fırsatınız oldu mu?\n\nKısaca özetlemek gerekirse; üyelik bitişlerini otomatik takip etmek, ders rezervasyonlarını mobil uygulamaya taşımak ve tahsilatı tek ekrandan görmek salon ekiplerine her hafta ciddi zaman kazandırıyor.\n\nUygun olduğunuz 15 dakikalık bir zaman dilimini paylaşırsanız sistemi {{isletme}} akışına göre canlı gösterebiliriz.\n\nİyi çalışmalar,\nOdivon Ekibi',
  },
  {
    key: 'vet',
    brand: 'Odivon Vet',
    audience: 'veteriner klinikleri ve hayvan hastaneleri',
    color: '#0ea5e9',
    colorDark: '#0369a1',
    soft: '#f0f9ff',
    headline: 'Kliniğinizin tüm medikal ve idari akışı tek ekranda',
    subline: 'Hasta kartı, muayene, aşı takvimi, stok, pet otel/kuaför ve kasa yönetimi bir arada.',
    pain:
      'Aşı tarihlerini kaçırmak, hasta geçmişini farklı dosyalarda aramak ve ilaç stoğunu geç fark etmek hem hasta takibini zorlaştırır hem de kliniğin günlük temposunu yavaşlatır.',
    features: [
      { tag: '01', title: 'Hasta & Sahip Kartı', text: 'Tür, ırk, kilo, alerji, tahlil ve tüm muayene geçmişi tek dijital dosyada.' },
      { tag: '02', title: 'Aşı & Kontrol Takvimi', text: 'Yaklaşan aşı ve kontroller için hasta sahiplerine otomatik hatırlatma gider.' },
      { tag: '03', title: 'Muayene & Yatış', text: 'Muayene, reçete, ameliyat ve yatan hasta süreçleri eksiksiz kayıt altına alınır.' },
      { tag: '04', title: 'Pet Otel & Kuaför', text: 'Konaklama, günlük bakım notları ve pet kuaför randevuları aynı takvimde.' },
      { tag: '05', title: 'İlaç & Mama Stoğu', text: 'Kritik stok ve son kullanma tarihi uyarılarıyla fire ve eksikleri önleyin.' },
      { tag: '06', title: 'Kasa & Cari Takip', text: 'Tahsilat, veresiye/cari bakiye ve günlük klinik gelir raporları anlık hazır.' },
    ],
    benefits: [
      'Mevcut hasta ve sahip kayıtlarınızı aktarmada birebir kurulum desteği',
      'Çoklu şube ve hekim/personel yetkilendirme yapısı',
      'Otomatik aşı hatırlatmalarıyla düzenli hasta dönüşü',
    ],
    adHeadline: 'Aşı takibini ve klinik operasyonunu Odivon Vet’e bırakın',
    adSubline: 'Hekimler hastaya odaklanırken randevu, stok ve cari süreçler düzenli ilerlesin.',
    waOffer:
      'Merhaba {{ad}}, ben Odivon ekibinden yazıyorum. {{isletme}} için hasta kartı, otomatik aşı hatırlatma, ilaç stoğu ve kasa takibini tek panelde toplayan Odivon Vet’i kısaca tanıtmak isterim.\n\n10 dakikalık canlı bir demo için uygun bir zamanınız var mı?',
    waFollowUp:
      'Merhaba {{ad}}, Odivon Vet hakkında yazmıştım. Klinikte en çok zaman alan kısım aşı hatırlatmaları mı, stok mu yoksa cari takip mi? İsterseniz sadece o ekranları 10 dakikada canlı gösterebilirim.',
    smsAd: '{{isletme}}: Hasta kartı, otomatik aşı takvimi, stok ve kasa tek panelde. Odivon Vet canlı demo: odivon.com',
    smsFollowUp: 'Merhaba {{ad}}, {{isletme}} için Odivon Vet canlı demo talep etmek isterseniz bu mesaja yanıt verebilirsiniz. odivon.com',
    followUpEmail:
      'Merhaba {{ad}},\n\n{{isletme}} için paylaştığımız Odivon Vet tanıtımına göz atma fırsatınız oldu mu?\n\nKliniklerin en hızlı fayda gördüğü alanların başında otomatik aşı ve kontrol hatırlatmaları ile tek ekranda hasta geçmişi geliyor; stok ve kasa da aynı sistemde ilerliyor.\n\nSize uygun kısa bir zaman aralığı paylaşırsanız 15 dakikalık canlı bir demo planlayabiliriz.\n\nİyi çalışmalar,\nOdivon Ekibi',
  },
  {
    key: 'hair',
    brand: 'Odivon ProHair',
    audience: 'kuaför ve berber salonları',
    color: '#8b5cf6',
    colorDark: '#6d28d9',
    soft: '#f5f3ff',
    headline: 'Koltuklarınız dolsun, randevu trafiği kendiliğinden aksın',
    subline: 'Online randevu, otomatik hatırlatma, müşteri formülleri, personel primi ve kasa tek yerde.',
    pain:
      'Gün boyu telefon ve mesaj trafiğiyle randevu ayarlamak, habersiz gelmeyen müşteriler ve kaybolan işlem/boya notları hem koltuk verimini düşürür hem de ekibi yorar.',
    features: [
      { tag: '01', title: '7/24 Online Randevu', text: 'Müşterileriniz salonunuza özel sayfadan uzman ve uygun saati kendisi seçer.' },
      { tag: '02', title: 'Otomatik Hatırlatma', text: 'Randevu onayı ve hatırlatmaları otomatik gider, gelmeme (no-show) oranı düşer.' },
      { tag: '03', title: 'Müşteri Kartı & Formül', text: 'Boya formülleri, işlem geçmişi ve müşteri tercihleri her ziyarette elinizin altında.' },
      { tag: '04', title: 'Personel Takvimi & Prim', text: 'Her uzmanın takvimi ayrı yönetilir; personel prim ve performans raporu otomatik çıkar.' },
      { tag: '05', title: 'Kasa & Paket Satışı', text: 'Hizmet, ürün ve seans paketi satışları; kalan haklar otomatik takip edilir.' },
      { tag: '06', title: 'Bekleme Listesi', text: 'İptal olan saatler bekleme listesindeki müşterilerle hızla doldurulur.' },
    ],
    benefits: [
      'Salonunuza özel online randevu sayfası kurulumu',
      'Ürün stoğu ve kritik seviye bildirimleri',
      'Kurulum ve ekip adaptasyonunda birebir destek',
    ],
    adHeadline: 'Boş koltuk kalmasın: Odivon ProHair ile modern salon yönetimi',
    adSubline: '7/24 online randevu, otomatik hatırlatma ve düzenli kasa takibi tek panelde.',
    waOffer:
      'Merhaba {{ad}}, ben Odivon ekibinden yazıyorum. {{isletme}} için 7/24 online randevu sayfası, otomatik hatırlatma, müşteri işlem geçmişi ve kasa/prim yönetimini tek panelde sunan Odivon ProHair’i tanıtmak isterim.\n\n10 dakikalık kısa bir demo için uygun bir zamanınız var mı?',
    waFollowUp:
      'Merhaba {{ad}}, Odivon ProHair hakkında yazmıştım. Telefon ve mesajla randevu organize etmek günde ciddi vakit alabiliyor; dilerseniz {{isletme}} için online randevu akışını 10 dakikada canlı gösterebilirim.',
    smsAd: '{{isletme}}: 7/24 online randevu, otomatik hatırlatma, kasa ve prim takibi tek panelde. Odivon ProHair demo: odivon.com',
    smsFollowUp: 'Merhaba {{ad}}, {{isletme}} için Odivon ProHair canlı demo planlamak isterseniz bize yazabilirsiniz. odivon.com',
    followUpEmail:
      'Merhaba {{ad}},\n\n{{isletme}} için gönderdiğimiz Odivon ProHair tanıtımını inceleme fırsatınız oldu mu?\n\nSalon ekiplerinin en çok rahatladığı iki nokta; müşterilerin 7/24 online randevu alabilmesi ve otomatik hatırlatmalarla boş kalan saatlerin azalması. Boya formülleri, personel primi ve kasa da aynı ekranda toplanıyor.\n\nUygun olduğunuz bir saati yazarsanız 15 dakikalık canlı bir demo ayarlayalım.\n\nİyi çalışmalar,\nOdivon Ekibi',
  },
  {
    key: 'beauty',
    brand: 'Odivon ProBeauty',
    audience: 'güzellik merkezleri ve estetik stüdyoları',
    color: '#ec4899',
    colorDark: '#be185d',
    soft: '#fdf2f8',
    headline: 'Mesai dışında bile randevu alan akıllı merkez yönetimi',
    subline: 'AI WhatsApp randevu asistanı, seans paketleri, cihaz/uzman takvimi ve müşteri takibi.',
    pain:
      'Akşam ve hafta sonu gelen mesajlara geç dönmek, lazer/cilt bakımı seans paketlerini elle takip etmek ve cihaz çakışmaları yaşamak potansiyel müşteri kaybına neden olur.',
    features: [
      { tag: '01', title: 'AI Randevu Asistanı', text: 'WhatsApp’tan yazan müşterilere 7/24 yanıt verir, uygun saate randevu oluşturur.' },
      { tag: '02', title: 'Online Rezervasyon', text: 'Müşteriler hizmet, uzman ve saat seçerek saniyeler içinde randevu alır.' },
      { tag: '03', title: 'Seans & Paket Takibi', text: 'Lazer, cilt bakımı ve bölgesel işlemlerde kalan seanslar otomatik düşer.' },
      { tag: '04', title: 'Uzman & Cihaz Takvimi', text: 'Oda, cihaz ve uzman planlaması tek takvimde yönetilir; çakışma yaşanmaz.' },
      { tag: '05', title: 'Müşteri Kartı & Onam', text: 'Uygulama geçmişi, notlar ve onam formları her müşteri kartında düzenli durur.' },
      { tag: '06', title: 'Gelir & Prim Raporları', text: 'Hizmet, paket ve uzman bazında kasa, taksit ve performans takibi.' },
    ],
    benefits: [
      'Mesai dışı gelen hiçbir randevu talebi kaçmaz',
      'Müşteri mobil erişimi ve otomatik seans hatırlatmaları',
      'Kurulum ve WhatsApp entegrasyonunda birebir destek',
    ],
    adHeadline: 'Mesai bitse de randevu almaya devam eden güzellik merkezi',
    adSubline: 'Odivon ProBeauty ile AI randevu asistanı, seans paketleri ve cihaz takvimi tek yerde.',
    waOffer:
      'Merhaba {{ad}}, ben Odivon ekibinden yazıyorum. {{isletme}} için WhatsApp’tan 7/24 randevu oluşturan yapay zekâ asistanını, seans paketi ve cihaz/uzman takibini birleştiren Odivon ProBeauty’yi tanıtmak isterim.\n\nAsistanı canlı görmek için 10 dakikalık bir demo ayarlayalım mı?',
    waFollowUp:
      'Merhaba {{ad}}, Odivon ProBeauty’nin AI randevu asistanı ve seans takibinden bahsetmiştim. Akşamları gelen mesajlara dönüş veya seans takibi tarafında nasıl ilerlediğini 10 dakikada canlı gösterebilirim.',
    smsAd: '{{isletme}}: 7/24 AI randevu asistanı, seans paketi ve cihaz takvimi tek panelde. Odivon ProBeauty demo: odivon.com',
    smsFollowUp: 'Merhaba {{ad}}, {{isletme}} için Odivon ProBeauty canlı demo planlamak isterseniz bize yanıt verebilirsiniz. odivon.com',
    followUpEmail:
      'Merhaba {{ad}},\n\n{{isletme}} için paylaştığımız Odivon ProBeauty tanıtımına göz atabildiniz mi?\n\nGüzellik merkezlerinin en çok ilgisini çeken özellik, mesai dışında bile gelen randevu taleplerini karşılayan yapay zekâ asistanı ve kalan seansları otomatik takip eden paket yapısı.\n\nUygun olduğunuz kısa bir zaman dilimini paylaşırsanız sistemi canlı olarak gösterebiliriz.\n\nİyi çalışmalar,\nOdivon Ekibi',
  },
  {
    key: 'diet',
    brand: 'Odivon Diet',
    audience: 'diyetisyenler ve beslenme klinikleri',
    color: '#16a34a',
    colorDark: '#15803d',
    soft: '#f0fdf4',
    headline: 'Danışan takibini modern, düzenli ve ölçülebilir hale getirin',
    subline: 'Danışan kartı, ölçüm grafikleri, kişiye özel beslenme planları, randevu ve mobil erişim.',
    pain:
      'Ölçümleri Excel’de, listeleri Word/PDF’te, randevuları telefon rehberinde tutmak hem vakit alır hem de danışana profesyonel bir takip deneyimi sunmayı zorlaştırır.',
    features: [
      { tag: '01', title: 'Danışan Dosyası', text: 'Sağlık geçmişi, alışkanlıklar, hedefler ve görüşme notları tek dijital kartta.' },
      { tag: '02', title: 'Ölçüm & İlerleme', text: 'Kilo, yağ/kas oranı ve çevre ölçümleri anlaşılır grafiklerle takip edilir.' },
      { tag: '03', title: 'Beslenme Planları', text: 'Hazır şablonlar ve öğün kütüphanesiyle dakikalar içinde kişiye özel plan oluşturun.' },
      { tag: '04', title: 'Randevu & Hatırlatma', text: 'Yüz yüze ve online görüşmeler tek takvimde; kontrol hatırlatmaları otomatik.' },
      { tag: '05', title: 'Danışan Mobil Erişimi', text: 'Danışanlarınız güncel listesini ve ilerleme grafiklerini telefonundan görür.' },
      { tag: '06', title: 'Paket & Tahsilat', text: 'Seans paketleri, ödemeler ve kalan görüşme hakları eksiksiz takip edilir.' },
    ],
    benefits: [
      'Mevcut danışan kayıtlarınızı aktarmada birebir destek',
      'Hem yüz yüze klinik hem online diyet danışmanlığına uygun',
      'Bulut tabanlı: bilgisayar, tablet ve mobilden erişim',
    ],
    adHeadline: 'Danışan takibini Excel ve dağınık dosyalardan kurtarın',
    adSubline: 'Odivon Diet ile ölçüm grafikleri, beslenme planları ve randevular tek platformda.',
    waOffer:
      'Merhaba {{ad}}, ben Odivon ekibinden yazıyorum. {{isletme}} için danışan kartı, ölçüm grafikleri, beslenme planı ve randevu takibini tek panelde sunan Odivon Diet’i kısaca tanıtmak isterim.\n\n10 dakikalık canlı bir demo için uygun bir zamanınız var mı?',
    waFollowUp:
      'Merhaba {{ad}}, Odivon Diet hakkında yazmıştım. Danışan ölçümlerini ve diyet listelerini şu an nasıl takip ediyorsunuz? Size 10 dakikada nasıl hızlandığını canlı gösterebilirim.',
    smsAd: '{{isletme}}: Danışan kartı, ölçüm grafikleri, diyet planı ve randevu tek panelde. Odivon Diet demo: odivon.com',
    smsFollowUp: 'Merhaba {{ad}}, {{isletme}} için Odivon Diet canlı demo ayarlamak isterseniz bize yanıt verebilirsiniz. odivon.com',
    followUpEmail:
      'Merhaba {{ad}},\n\n{{isletme}} için gönderdiğimiz Odivon Diet tanıtımını inceleme fırsatınız oldu mu?\n\nDiyetisyenlerin en çok zaman kazandığı alan; tüm ölçüm geçmişinin grafiklerle tek kartta durması ve kişiye özel beslenme planlarının şablonlarla dakikalar içinde hazırlanması.\n\nUygun bir zaman paylaşırsanız 15 dakikalık canlı bir demo planlayabiliriz.\n\nİyi çalışmalar,\nOdivon Ekibi',
  },
];

// ------------------------------------------------------------------ Modern HTML Broşür

function heroBlock(p: ProductPitch, badge: string, title: string, subtitle: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0f172a;border-radius:14px;overflow:hidden;margin:0 0 22px">
<tr><td style="height:4px;background:${p.color};font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="padding:26px 24px 24px">
<span style="display:inline-block;padding:4px 10px;border-radius:999px;background:rgba(255,255,255,0.1);color:#e2e8f0;font-size:11px;font-weight:700;letter-spacing:.7px;text-transform:uppercase">${badge}</span>
<div style="font-size:23px;line-height:1.25;font-weight:800;color:#ffffff;margin:12px 0 8px;letter-spacing:-0.3px">${title}</div>
<div style="font-size:14px;line-height:1.55;color:#cbd5e1">${subtitle}</div>
</td></tr></table>`;
}

function painCallout(p: ProductPitch): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-left:3px solid ${p.color};border-radius:10px;margin:0 0 22px">
<tr><td style="padding:14px 16px;font-size:13px;line-height:1.6;color:#475569">${p.pain}</td></tr>
</table>`;
}

function featureCell(f: Feature, p: ProductPitch): string {
  return `<td width="50%" valign="top" style="padding:5px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #e2e8f0;border-radius:12px">
<tr><td style="padding:14px 15px">
<span style="display:inline-block;padding:2px 8px;border-radius:6px;background:${p.soft};color:${p.colorDark};font-size:11px;font-weight:800;letter-spacing:.5px">${f.tag}</span>
<div style="font-weight:700;font-size:13.5px;margin:9px 0 4px;color:#0f172a;letter-spacing:-0.1px">${f.title}</div>
<div style="font-size:12.5px;line-height:1.5;color:#64748b">${f.text}</div>
</td></tr></table></td>`;
}

function featureGrid(p: ProductPitch): string {
  const rows: string[] = [];
  for (let i = 0; i < p.features.length; i += 2) {
    rows.push(`<tr>${featureCell(p.features[i], p)}${p.features[i + 1] ? featureCell(p.features[i + 1], p) : '<td></td>'}</tr>`);
  }
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px -5px 10px">${rows.join('')}</table>`;
}

function benefitList(p: ProductPitch): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 4px">${p.benefits
    .map(
      (b) => `<tr><td width="26" valign="top" style="padding:4px 0"><span style="display:inline-block;width:18px;height:18px;line-height:18px;text-align:center;border-radius:999px;background:${p.soft};color:${p.colorDark};font-size:11px;font-weight:800">&#10003;</span></td><td style="font-size:13.5px;line-height:1.5;color:#334155;padding:4px 0">${b}</td></tr>`,
    )
    .join('')}</table>`;
}

function demoCallout(p: ProductPitch, heading: string, detail: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${p.soft};border:1px solid #e2e8f0;border-radius:14px;margin:20px 0 18px">
<tr><td style="padding:18px 20px">
<div style="font-size:11px;font-weight:800;letter-spacing:.9px;text-transform:uppercase;color:${p.colorDark}">${heading}</div>
<div style="font-size:15px;font-weight:700;color:#0f172a;margin:6px 0 4px">{{isletme}} için 15 dakikalık birebir canlı demo</div>
<div style="font-size:13px;line-height:1.55;color:#475569">${detail}</div>
</td></tr></table>`;
}

function brochureOffer(p: ProductPitch): string {
  return [
    heroBlock(p, p.brand, p.headline, p.subline),
    `<p style="margin:0 0 12px;font-size:14.5px;color:#0f172a;font-weight:600">Merhaba {{ad}},</p>`,
    `<p style="margin:0 0 14px">${p.audience.charAt(0).toLocaleUpperCase('tr-TR') + p.audience.slice(1)} için geliştirdiğimiz <strong>${p.brand}</strong> platformunu {{isletme}} özelinde kısaca paylaşmak istedik.</p>`,
    painCallout(p),
    `<div style="font-size:11px;font-weight:800;letter-spacing:1px;text-transform:uppercase;color:#64748b;margin:4px 0 6px">Öne Çıkan Modüller</div>`,
    featureGrid(p),
    `<div style="font-size:11px;font-weight:800;letter-spacing:1px;text-transform:uppercase;color:#64748b;margin:18px 0 6px">Geçiş ve Destek</div>`,
    benefitList(p),
    demoCallout(
      p,
      'Ücretsiz Canlı Demo',
      'Mevcut iş akışınıza göre sistemi birlikte inceleyelim; kurulum ve veri aktarımı adımlarını netleştirelim. Bu e-postayı yanıtlamanız yeterli.',
    ),
    `<p style="margin:12px 0 0;color:#475569">İyi çalışmalar,<br><strong style="color:#0f172a">Odivon Ekibi</strong></p>`,
  ].join('\n');
}

function brochureAd(p: ProductPitch): string {
  const top = p.features.slice(0, 4);
  return [
    heroBlock(p, `${p.brand} · Tanıtım`, p.adHeadline, p.adSubline),
    `<p style="margin:0 0 12px;font-size:14.5px;color:#0f172a;font-weight:600">Merhaba {{ad}},</p>`,
    `<p style="margin:0 0 16px">{{isletme}} operasyonunu hızlandırmak ve tüm süreçleri tek ekranda toplamak için ${p.brand}’in öne çıkan özelliklerini derledik:</p>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px">${top
      .map(
        (f) =>
          `<tr><td width="44" valign="top" style="padding:7px 0"><span style="display:inline-block;padding:4px 9px;border-radius:8px;background:${p.soft};color:${p.colorDark};font-size:11px;font-weight:800">${f.tag}</span></td><td style="padding:6px 0;border-bottom:1px solid #f1f5f9"><div style="font-weight:700;font-size:14px;color:#0f172a">${f.title}</div><div style="font-size:13px;line-height:1.5;color:#64748b;margin-top:2px">${f.text}</div></td></tr>`,
      )
      .join('')}</table>`,
    demoCallout(
      p,
      'Kişiselleştirilmiş Sunum',
      'İhtiyaçlarınıza uygun modülleri birlikte seçelim. Kısa bir demo planlamak için aşağıdaki butona tıklamanız veya bu e-postayı yanıtlamanız yeterli.',
    ),
    `<p style="margin:12px 0 0;color:#475569">İyi çalışmalar,<br><strong style="color:#0f172a">Odivon Ekibi</strong></p>`,
  ].join('\n');
}

// ------------------------------------------------------------------ Katalog (fiyat bilgisiz)

function build(p: ProductPitch): LibraryTemplate[] {
  const base = {
    builtIn: true as const,
    product: p.key,
    price: null,
    pricePlan: null,
    validDays: null,
    whatsappTemplate: null,
    active: true as const,
  };
  return [
    {
      ...base,
      id: `${LIBRARY_PREFIX}${p.key}:email-brochure`,
      name: `${p.brand} · Modern Tanıtım Broşürü`,
      description: 'Fiyat bilgisiz modern ürün tanıtımı, 6 modül kartı ve canlı demo çağrısı (HTML).',
      channel: 'email',
      kind: 'offer',
      subject: `{{isletme}} için ${p.brand} tanıtımı`,
      body: brochureOffer(p),
      bodyFormat: 'html',
      ctaUrl: '{{demo_linki}}',
      ctaLabel: 'Ücretsiz Demo Planla',
    },
    {
      ...base,
      id: `${LIBRARY_PREFIX}${p.key}:email-campaign`,
      name: `${p.brand} · Öne Çıkan Özellikler (Kısa Broşür)`,
      description: 'Fiyat bilgisiz, hızlı okunan 4 özellikli tanıtım bülteni (HTML).',
      channel: 'email',
      kind: 'ad',
      subject: `${p.brand}: {{isletme}} için daha düzenli operasyon`,
      body: brochureAd(p),
      bodyFormat: 'html',
      ctaUrl: '{{demo_linki}}',
      ctaLabel: 'Canlı Demo İste',
    },
    {
      ...base,
      id: `${LIBRARY_PREFIX}${p.key}:email-followup`,
      name: `${p.brand} · Takip E-postası`,
      description: 'İlk tanıtımdan 3-5 gün sonra fiyat baskısı olmadan nazik hatırlatma.',
      channel: 'email',
      kind: 'followup',
      subject: `Re: {{isletme}} için ${p.brand} tanıtımı`,
      body: p.followUpEmail,
      bodyFormat: 'text',
      ctaUrl: '{{demo_linki}}',
      ctaLabel: 'Uygun Saati Seç',
    },
    {
      ...base,
      id: `${LIBRARY_PREFIX}${p.key}:whatsapp-offer`,
      name: `${p.brand} · WhatsApp İlk Tanıtım`,
      description: 'Fiyat bilgisiz, kısa ve samimi tanıtım + 10 dk demo daveti.',
      channel: 'whatsapp',
      kind: 'offer',
      subject: '',
      body: p.waOffer,
      bodyFormat: 'text',
      ctaUrl: null,
      ctaLabel: null,
    },
    {
      ...base,
      id: `${LIBRARY_PREFIX}${p.key}:whatsapp-followup`,
      name: `${p.brand} · WhatsApp Takip`,
      description: 'Cevap gelmeyen işletme için ihtiyaç odaklı kısa soru.',
      channel: 'whatsapp',
      kind: 'followup',
      subject: '',
      body: p.waFollowUp,
      bodyFormat: 'text',
      ctaUrl: null,
      ctaLabel: null,
    },
    {
      ...base,
      id: `${LIBRARY_PREFIX}${p.key}:sms-campaign`,
      name: `${p.brand} · SMS Tanıtım`,
      description: 'Fiyat bilgisiz kısa tanıtım ve demo linki (~2 SMS parça).',
      channel: 'sms',
      kind: 'ad',
      subject: '',
      body: p.smsAd,
      bodyFormat: 'text',
      ctaUrl: null,
      ctaLabel: null,
    },
    {
      ...base,
      id: `${LIBRARY_PREFIX}${p.key}:sms-followup`,
      name: `${p.brand} · SMS Demo Hatırlatma`,
      description: 'Kısa ve sade demo hatırlatma mesajı.',
      channel: 'sms',
      kind: 'followup',
      subject: '',
      body: p.smsFollowUp,
      bodyFormat: 'text',
      ctaUrl: null,
      ctaLabel: null,
    },
  ];
}

export const SALES_TEMPLATE_LIBRARY: LibraryTemplate[] = PITCHES.flatMap(build);

export function isLibraryId(id: string | null | undefined): boolean {
  return Boolean(id && id.startsWith(LIBRARY_PREFIX));
}

export function findLibraryTemplate(id: string): LibraryTemplate | undefined {
  return SALES_TEMPLATE_LIBRARY.find((t) => t.id === id);
}

/** AI mesaj/reklam yazımında kullanılan ürün bilgileri (AI bunların dışında özellik uydurmaz). */
export function productFacts(product: string | null | undefined): string | null {
  const p = PITCHES.find((x) => x.key === product);
  if (!p) return null;
  return [
    `Marka: ${p.brand} (hedef: ${p.audience})`,
    `Ana mesaj: ${p.headline}`,
    `Sorun: ${p.pain}`,
    'Özellikler:',
    ...p.features.map((f) => `- ${f.title}: ${f.text}`),
    'Faydalar:',
    ...p.benefits.map((b) => `- ${b}`),
  ].join('\n');
}
