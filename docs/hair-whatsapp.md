# OdivonPro Hair: WhatsApp randevu mesajları

Salon, **Ayarlar → Bildirimler → "Randevu onay, hatırlatma ve iptal mesajlarını WhatsApp ile gönder"**
kutusunu açtığında randevu mesajları önce WhatsApp'tan gider. WhatsApp mesajı gitmezse (numara
WhatsApp kullanmıyor, şablon reddedildi vb.) aynı mesaj SMS ile gönderilir. Her deneme SMS
geçmişine `channel: whatsapp` olarak yazılır.

Gönderim Meta WhatsApp Cloud API ile yapılır. Tüm salonlar Odivon'un tek WhatsApp işletme
numarasını kullanır; mesajın içinde salon adı geçer.

## 1. Meta tarafı (bir kez)

1. business.facebook.com'da Odivon işletme hesabını doğrulayın (vergi levhası / ticaret sicil).
2. developers.facebook.com → Uygulama oluştur → "WhatsApp" ürününü ekleyin.
3. WhatsApp → API Setup: işletme telefon numarasını ekleyip doğrulayın. **Phone number ID**'yi not edin.
4. Business Settings → System users → bir sistem kullanıcısı oluşturun, uygulamaya
   `whatsapp_business_messaging` yetkisiyle kalıcı token üretin.
5. WhatsApp Manager → Message templates → aşağıdaki üç şablonu **Utility** kategorisinde,
   dil **Turkish (tr)** olarak oluşturup onaya gönderin.

| Şablon adı | Gövde metni |
|---|---|
| `odivon_randevu_onay` | Sayın {{1}}, {{2}} randevunuz {{3}} {{4}} için onaylandı. |
| `odivon_randevu_hatirlatma` | Sayın {{1}}, {{2}} randevunuzu hatırlatırız: {{3}} {{4}}. Görüşmek üzere! |
| `odivon_randevu_iptal` | Sayın {{1}}, {{2}} {{3}} {{4}} randevunuz iptal edilmiştir. |

Parametreler her zaman bu sırayla gönderilir: {{1}} müşteri adı, {{2}} salon adı, {{3}} tarih
(gg.aa.yyyy), {{4}} saat. Şablon adlarını değiştirirseniz `WHATSAPP_TEMPLATE_*` değişkenlerini
de güncelleyin.

## 2. MainApi Worker secret'ları

```
wrangler secret put WHATSAPP_TOKEN
wrangler secret put WHATSAPP_PHONE_NUMBER_ID
```

İsteğe bağlı: `WHATSAPP_TEMPLATE_LANG` (varsayılan `tr`), `WHATSAPP_TEMPLATE_CONFIRMATION`,
`WHATSAPP_TEMPLATE_REMINDER`, `WHATSAPP_TEMPLATE_CANCELLATION`, `WHATSAPP_API_VERSION`
(varsayılan `v21.0`).

## 3. Kontrol

Panelde Ayarlar → Bildirimler sekmesi "WhatsApp: bağlı" göstermeli
(`GET /hair/notifications/sms-status` → `whatsapp.configured: true`).

## Notlar

- Meta, işletmenin başlattığı her konuşmayı ücretlendirir (Utility kategorisi, Türkiye fiyatı).
- Müşteriden WhatsApp ile bildirim almak için açık rıza alınmalıdır (KVKK). Ticari / kampanya
  mesajları bu şablonlarla gönderilmez; onlar İYS izni gerektirir.
