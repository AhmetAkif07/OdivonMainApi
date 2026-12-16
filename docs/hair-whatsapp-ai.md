# OdivonPro Hair: Odivon AI — WhatsApp randevu asistanı ve kayıp müşteri geri kazanımı

## 1. Kayıp müşteri geri kazanımı (`/hair/ai/winback`)

- Her müşterinin tamamlanmış randevularından **kişisel ziyaret aralığı** (aralıkların medyanı) hesaplanır.
  En az 3 ziyareti olmayan müşteride salonun `reengagementDays` ayarı kullanılır.
- Son ziyaretten bu yana geçen gün, aralığın 1,2 katını geçince müşteri listelenir:
  `due` (zamanı geçti, < 2×), `risk` (2–4×), `lost` (> 4×). İleri tarihli randevusu olanlar, pasif,
  anonimleştirilmiş ve telefonsuz müşteriler listelenmez.
- `POST drafts`: AI etkinse kişiye özel mesaj (modele yalnızca ad, hizmet adı ve gün sayıları gider),
  değilse hazır şablon. Hiçbir şey gönderilmez.
- `POST send`: yalnızca İYS (ticari ileti) izni olan müşterilere SMS; diğerleri atlanır. `winbackSentAt` yazılır.
- `POST contacted`: salon mesajı kendi WhatsApp'ından gönderdiyse müşteriyi "iletişime geçildi" işaretler.
- Sonuç: son 60 günde mesaj gidenlerden sonradan randevu alanlar ve tutarı (`results`).

## 2. WhatsApp AI randevu asistanı (`/hair/ai/whatsapp`)

Müşteri salonun WhatsApp Business numarasına yazar → Meta webhook → Odivon AI (Claude Haiku 5.5)
salon bilgisi, hizmet listesi ve boş saatlerle cevap verir; müşteri özeti onaylarsa randevuyu
`source: whatsapp` ile oluşturur (online randevu gibi: `autoConfirmOnlineBooking` kapalıysa beklemede).
Şikayet, ödeme, alerji gibi konularda sohbeti çalışana devreder (`mode: human`) ve bildirim gönderir.
Panelden çalışan cevap yazabilir (24 saat penceresi içinde) veya sohbeti tekrar AI'ya verebilir.
`POST simulate` panelde deneme sohbetidir: gerçek veriyle çalışır ama randevu oluşturmaz.

### Kurulum (bir kez, Odivon tarafı)

1. developers.facebook.com → uygulama (Business türü) → **WhatsApp** ürününü ekleyin.
2. Business Manager → Sistem kullanıcısı → `whatsapp_business_messaging` ve
   `whatsapp_business_management` izinli **kalıcı token** → `WHATSAPP_TOKEN` (Worker secret).
3. Uygulama Ayarları → Temel → **App Secret** → `WHATSAPP_APP_SECRET`.
4. Rastgele bir doğrulama metni → `WHATSAPP_VERIFY_TOKEN`.
5. WhatsApp → Configuration → Webhook:
   URL `https://mainapi.odivon.com/api/v1/hair/public/whatsapp/webhook`, Verify token = 4. adımdaki metin,
   **messages** alanına abone olun.
6. `ANTHROPIC_API_KEY` tanımlı olmalı (AI kapalıysa mesajlar yalnızca panele düşer).

### Her salon için

1. Salonun numarası Odivon'un Meta işletme hesabındaki WhatsApp Business hesabına eklenir
   (ileride Embedded Signup ile salon kendisi bağlayacak). Numara normal WhatsApp uygulamasında kullanılmıyor olmalı.
2. Meta'daki **Phone number ID** panelde Odivon AI → WhatsApp Asistanı → Kurulum'a girilir, asistan açılır.
3. Panelde "Dene" sekmesinden test edilir.

Maliyet: müşterinin başlattığı sohbetlerde (24 saat içindeki cevaplar) Meta ücret almaz; AI yanıtı başına
Haiku 5.5 ile yaklaşık 0,001–0,003 $.
