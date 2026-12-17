# Meta WhatsApp entegrasyon planı (tüm ürünler)

Hazırlanma: 16 Aralık 2026. Meta kuralları Meta'nın güncel geliştirici dokümanlarından alındı; her bölümün sonunda kaynak var.
Doğrulanamayan bilgiler **Doğrulanmadı** notuyla işaretli.

## Özet

- **Tek Meta uygulaması, tek webhook, tek WhatsApp modülü.** Bütün ürünler MainApi'deki ortak bir WhatsApp katmanını kullanır. Ürünler sadece "şu kiracı, şu şablonla, şu kişiye gönder" der.
- **Müşteri kendi numarasından gönderir.** Odivon, Meta'da **Tech Provider** olur. Müşteri ürün panelindeki "WhatsApp'ı bağla" butonuyla Meta'nın **Embedded Signup** penceresini açar. Kendi işletme hesabını ve numarasını bağlar.
- **Meta ücretini müşteri öder.** Tech Provider müşterileri Meta'ya kendi kartlarını tanımlar. Odivon'un Meta'ya mesaj ücreti borcu oluşmaz.
- **Numarası WhatsApp Business uygulamasında olan müşteri numarasını kaybetmez.** "Coexistence" akışıyla aynı numara hem telefondaki uygulamada hem API'de çalışır.
- **Senin işin Meta tarafı:** işletme doğrulaması, uygulama, App Review ve Tech Provider kaydı. Bunlar haftalar sürebilir; kod beklemeden başlanmalı ([bölüm 8](#8-senin-yapacakların)).

---

## 1. Bugünkü durum

Kodda WhatsApp üç ayrı yerde, birbirinden habersiz duruyor:

| Yer | Ne yapıyor | Sorun |
|---|---|---|
| `src/modules/beauty/ai-assistant/beauty-whatsapp.service.ts` | Güzellik salonu AI asistanı. Gelen mesaja Claude yanıtı gönderir. | Tek bir global token (`WHATSAPP_ACCESS_TOKEN`) kullanıyor. Yani sadece Odivon'un kendi Meta hesabındaki numaralarla çalışır, müşterinin kendi hesabıyla çalışamaz. `phone_number_id` elle giriliyor. Eşleme Firestore'da. |
| `src/modules/platform/sales/sales-channels.service.ts` | Odivon'un kendi satış mesajları | Odivon'un kendi numarası; bu doğru kullanım, kalacak. |
| Hair, gym, vet vb. bildirim alanları | `whatsapp` kanal adı, rıza alanları | Gönderen bir altyapı yok; SMS'e düşüyor. |

Ortak eksikler:
- **Graph API sürümü:** Kod `v21.0` kullanıyor. Meta her sürümü yaklaşık iki yıl destekler; v21.0 Ekim 2024'te çıktı, yani destek süresi dolmak üzere ya da doldu. Süresi dolan sürümle yapılan çağrılar Meta'da bir sonraki sürüme yönlendirilir, ama davranış farkı sürpriz yaratabilir. Sürüm tek bir ayardan okunmalı.
- **Kiracı başına token yok:** Müşteri kendi hesabını bağladığında Meta o müşteriye özel bir token verir. Bunu şifreli saklayacak bir yer yok.
- **Şablon yönetimi, durum takibi, 24 saat penceresi ve opt-out yok.**
- **Webhook sadece beauty'de.** Bir Meta uygulamasının tek bir callback adresi olur. İkinci bir ürün ayrı webhook açamaz; ortak bir giriş noktası gerekir.

## 2. Mimari kararı: 26 ürün tek yerden mi?

**Evet, tek yerden.** Gerekçeler:

1. **Meta, Tech Provider'ın bütün müşterilerinin webhook'larını uygulamanın tek callback adresine gönderir.** 26 ürün için 26 Meta uygulaması açmak, 26 ayrı işletme doğrulaması, App Review ve Tech Provider kaydı demek. Ayrıca her biri ayrı ayrı haftada 10 müşteri sınırıyla başlar.
2. **Müşteri, Embedded Signup penceresinde "Odivon" adını görür.** Ürün adı (Odivon Diyet, Odivon Kuaför) bizim panelimizde kalır. Bu bir sorun değil.
3. **Bir kiracının birden çok ürünü olabilir.** Kiracı numarasını bir kez bağlar; hangi ürünlerin bu numarayı kullanacağını biz yönetiriz.
4. **Maliyet:** Tek modül, tek tablo seti, tek cron.

```
                 Meta (tek uygulama: "Odivon")
                          │  webhook (tek URL)
                          ▼
   MainApi  /api/v1/whatsapp/webhook  ── imza kontrolü, hızlı 200
                          │
                 WhatsApp platform modülü
     ┌──────────┬─────────┴─────────┬──────────────┐
  Bağlantı    Gönderim          Şablon          Gelen mesaj
 (Embedded   (kuyruk, 24s       kütüphanesi     yönlendirici
  Signup)    pencere, SMS'e     (ürün başına)   (numara → kiracı
             düşme, opt-out)                    → ürün handler'ı)
                          │
     beauty · hair · vet · gym · diet · apm · spa · drivingschool · …
```

Ürünler WhatsApp'a doğrudan değil, şu arayüzle erişir:

```ts
whatsapp.send({ tenantId, product: 'hair', to: '+905551112233',
                template: 'randevu_hatirlatma', params: { musteri_adi, saat },
                fallback: 'sms', idempotencyKey })
whatsapp.onInbound('beauty', handler)   // gelen mesajları ürüne dağıtır
```

## 3. Müşteri kendi işletme hesabından nasıl gönderecek?

### Bağlanma yolları

| Yol | Kimin için | Nasıl |
|---|---|---|
| **A. Embedded Signup, yeni numara** | WhatsApp API'yi hiç kullanmamış, numarası WhatsApp'ta olmayan işletme | Pencerede Meta işletme portföyünü seçer ya da oluşturur, numarasını SMS/sesli aramayla doğrular, görünen adı girer. |
| **B. Embedded Signup + Coexistence** | Numarası **WhatsApp Business uygulamasında** kullanılan işletme (kuaför, salon, klinik için en olası durum) | Numarayı girince akış kendiliğinden Coexistence'a geçer. Müşteri telefondaki WhatsApp Business uygulamasından QR okutur. Numara uygulamada da çalışmaya devam eder. |
| **C. Odivon'un kendi numarası** | Sadece Odivon'un kendi işi (satış, destek, fatura hatırlatması) | Mevcut `SALES_WHATSAPP_PHONE_NUMBER_ID` gibi. Kiracıların kendi müşterilerine Odivon numarasından mesaj atılmaz (aşağıda). |

**C'yi kiracılar için neden önermiyorum:**
- Alıcı mesajı "Odivon"dan görür, salondan değil. Kimlik karışır ve engellemeler artar.
- Bir kiracının kötü kullanımı bütün kiracıların ortak numarasının kalitesini düşürür.
- Bütün mesaj ücretleri Odivon'a yazılır.

**Coexistence kısıtları:**
- WhatsApp Business uygulaması en az 2.24.17 olmalı.
- Numara saniyede en fazla 20 mesaj gönderebilir; küçük işletme için yeterli.
- Grup sohbetleri API'ye aktarılmaz.
- Bağlı cihazlar (WhatsApp Web vb.) kopar, yeniden bağlanmaları gerekir.
- Bağlantıdan sonraki **24 saat içinde** kişi ve mesaj geçmişi senkronize edilmezse müşterinin akışı baştan yapması gerekir.

### Bağlanma akışı (teknik)

1. Müşteri panelde **WhatsApp'ı bağla**'ya basar.
   26 ayrı panele Facebook SDK'sı gömmek yerine tek bir sayfa öneriyorum: `https://connect.odivon.com/whatsapp?t=<kısa ömürlü bilet>`.
   Meta, Embedded Signup'ın çalışacağı alan adlarını Facebook Login ayarlarında ister. Tek sayfayla tek alan adı yeter.
2. Sayfa, Facebook JS SDK ile `FB.login` çağrısını Embedded Signup yapılandırma ID'si (`config_id`) ve **v4** sürümüyle açar.
   v2 ve v3, 15 Ekim 2026'da kullanımdan kalktı.
3. Akış bitince sayfa iki şey alır:
   - Oturum olayından `waba_id` ve `phone_number_id`.
   - `FB.login` yanıtından tek kullanımlık `code`.
4. Sayfa bunları MainApi'ye gönderir: `POST /api/v1/whatsapp/connections`. MainApi sırasıyla şunları yapar (hepsi sunucudan sunucuya):
   1. **Token alma:** `GET /oauth/access_token?client_id=<APP_ID>&client_secret=<APP_SECRET>&code=<CODE>`. Dönen değer, o müşteriye özel **business integration system user token**'dır. Şifrelenip saklanır.
   2. **Webhook aboneliği:** `POST /<WABA_ID>/subscribed_apps`. Yapılmazsa müşterinin mesajları bize gelmez.
   3. **Numara kaydı:** `POST /<PHONE_NUMBER_ID>/register` ve 6 haneli PIN. PIN'i biz üretir, şifreli saklarız. Coexistence'ta bu adım atlanır.
   4. **Kontrol:** `GET /debug_token` ile token'ın tipi, izinleri ve süresi; `GET /<PHONE_NUMBER_ID>` ile numaranın durumu, görünen adı ve kalitesi.
   5. **Şablonlar:** Kiracının ürünlerine ait şablon seti müşterinin hesabında oluşturulur ([bölüm 5](#5-şablonlar-26-ürün-için-kütüphane)).
   6. **Ödeme:** Ödeme yöntemi API'den okunamıyor. `primary_funding_id` alanını Meta sadece Solution Partner'lara veriyor; Odivon'un uygulamasında `10` hatası döndü (17 Aralık 2026'da denendi). Panel, müşteriye WhatsApp Manager'dan kart eklemesini hatırlatır. Kart yoksa ilk şablon gönderimi `131042` hatasıyla döner; sistem bunu yakalayıp "ödeme yöntemi eksik" olarak gösterir.
5. Coexistence ise kişi ve geçmiş senkronizasyonu 24 saat içinde başlatılır.

**Doğrulanmadı:** Business token'ın son kullanma süresi okuduğumuz sayfalarda yazmıyor. Bağlantıda `debug_token` ile `expires_at` okunup saklanacak; günlük sağlık kontrolü süresi yaklaşan ya da geçersiz (`190`) token'ı yakalayıp müşteriden yeniden bağlanmasını isteyecek.

Kaynaklar: [Onboarding customers as a Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider),
[Embedded Signup](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview),
[Onboard WhatsApp Business app users](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users/)

## 4. Meta kuralları ve şartları

### Odivon'un sağlaması gerekenler (Tech Provider)

| Şart | Açıklama |
|---|---|
| **İşletme doğrulaması** | Odivon'un Meta işletme portföyü doğrulanmış olmalı. App Review bundan önce başlayamaz. Şirket adı, adres, telefon, alan adı ve gerekirse belge istenir. |
| **Uygulama ayarları** | Uygulama simgesi, gizlilik politikası adresi, kategori. |
| **App Review, "Advanced access"** | `whatsapp_business_messaging` ve `whatsapp_business_management`. Bu iki izin onaylanmadan müşteri bağlanamaz; başka bir işletmenin hesabına yapılan çağrılar `200` hatası verir. |
| **App Review videoları** | (1) Uygulamamızdan gönderilen bir mesajın WhatsApp'ta alınması. (2) Uygulamamızdan bir şablon oluşturulması. |
| **Uygulama Live modda** | Development modunda akışı sadece uygulamada rolü olan kişiler görür. |
| **Müşteri sınırı** | Başlangıçta 7 günde **10 yeni müşteri**. İşletme doğrulaması, App Review ve Access Verification tamamlanınca 7 günde **200**. Daha fazlası için Meta Business Partner başvurusu gerekir. |

**Not:** Meta'nın değişiklik kayıtları "Tech Provider olmak için Access Verification artık gerekmiyor" diyor. Embedded Signup sayfası ise 200 sınırı için hâlâ Access Verification sayıyor. İki sayfa çelişiyor; Meta panelindeki "Partner overview" ekranı hangisinin geçerli olduğunu gösterecek.

Kaynaklar: [Become a Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers),
[WhatsApp changelog](https://developers.facebook.com/documentation/business-messaging/whatsapp/changelog)

### Müşterinin (kiracının) sağlaması gerekenler

- Bir Facebook hesabı ve Meta işletme portföyü. Embedded Signup içinde oluşturulabilir.
- SMS veya sesli arama alabilen bir numara. Coexistence değilse numaranın WhatsApp'tan silinmiş olması gerekir.
- **Kendi ödeme yöntemi.** Tech Provider müşterileri ödeme yöntemini kendi Messaging account'larına ekler. Kredi hattı paylaşımı sadece Solution Partner'lara açık.
- Yeni portföylerde en fazla 2 numara. İşletme doğrulanırsa 20'ye çıkar.
- Mesajlaşma limiti 24 saatte 250 tekil kişiyle başlar. İşletme doğrulaması ve kaliteli kullanımla 2.000, sonra kendiliğinden 10.000 ve üstüne çıkar. Hatırlatma gönderen küçük bir işletme için 250 yeterli; toplu kampanya için yetmez.

### Mesajlaşma kuralları (kodun uygulaması gerekenler)

- **Opt-in:** Meta, işletmenin kişiye WhatsApp'tan yazmadan önce onay almasını şart koşar. Her ürünün müşteri kaydında WhatsApp onayı, kaynağı ve tarihi tutulmalı. Hair ve gym'de rıza alanları zaten var.
- **24 saat penceresi:** Kişi son 24 saatte yazmadıysa sadece onaylı şablon gönderilebilir (`131047`).
- **Opt-out:** "Durdur" yazan ya da pazarlama mesajlarını engelleyen kişiye (`131050`) pazarlama gönderilmez. Bu kayıt kiracı bazında tutulur.
- **Kalite:** Engellenen ve raporlanan mesajlar numaranın ve şablonun kalitesini düşürür. Kırmızıya düşen şablon önce 3, sonra 6 saat duraklatılır, üçüncüde kapatılır. Bu yüzden ürünler pazarlama mesajını sınırlı göndermeli.
- **Hassas veri:** Vet ve diyet gibi ürünlerde sağlık ayrıntısı mesaj metnine konmamalı. Kimlik veya kart numarası isteyen şablonlar reddedilir.
- **Ücret:** Sadece iletilen mesajlar ücretlenir. Fiyat kategoriye (marketing, utility, authentication) ve alıcının ülkesine göre değişir. 1 Ekim 2026'dan beri şablon dışı (service) mesajlar da ücretli; numara başına ayda 1.000'i ücretsiz.

Kaynaklar: [Pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing),
[Messaging limits](https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits)

### Türkiye tarafı (hukuki kontrol gerekir)

Bu kısım hukuki görüş değildir; sözleşme ve aydınlatma metinleri için avukata danışılmalı.
- **Ticari elektronik ileti (6563 sayılı Kanun) ve İYS:** Pazarlama mesajları için alıcının onayı ve gönderen işletmenin İYS kaydı gerekir. Gönderen kiracıdır, Odivon değil. Randevu ve ödeme hatırlatması gibi bilgilendirme mesajları genelde bu onaydan muaftır. Sistem pazarlama şablonlarını İYS onayı olmayan kişilere göndermemeli.
- **KVKK:** Odivon kiracı adına veri işleyen konumunda. Veri Meta'ya, yani yurt dışına aktarılıyor. Kiracı sözleşmesine ve aydınlatma metinlerine WhatsApp maddesi eklenmeli.

## 5. Şablonlar: 26 ürün için kütüphane

Şablonlar müşterinin WhatsApp hesabına aittir; Odivon'un hesabındaki şablon müşterinin numarasından gönderilemez. Bu yüzden:

- **Kod içinde ürün başına bir şablon kütüphanesi** olur: ad, kategori, Türkçe metin, isimli değişkenler, örnek değerler, butonlar.
- **İsim öneki:** `odv_` (örneğin `odv_randevu_hatirlatma`). Müşterinin kendi şablonlarıyla karışmaz.
- **Ne zaman oluşturulur:** Müşteri bağlandığında ve yeni bir ürün açtığında, o ürünün şablonları müşterinin hesabında API ile oluşturulur.
- **Durum takibi:** `message_template_status_update` webhook'u ile. Onaylanmamış şablonla gönderim istenirse SMS'e düşülür.
- **Paylaşılan şablonlar:** Randevu hatırlatma, ödeme hatırlatma ve doğrulama kodu gibi ortak şablonlar bir kez tanımlanır, ürünler paylaşır. Böylece 26 ürün × N şablon patlaması olmaz. Doğrulanmamış portföyde 250 şablon sınırı var; bu yaklaşımla bir kiracı 30–40 şablonu geçmez.
- **Metin kuralları:** Değişkenle başlayıp bitmeyen, kategorisi doğru seçilmiş metinler. Meta yanlış kategoriyi kendisi düzeltip onaylar ama fiyat değişir.

| Ortak şablon | Kategori | Kullanan ürünler (örnek) |
|---|---|---|
| `odv_randevu_onay`, `odv_randevu_hatirlatma`, `odv_randevu_iptal` | utility | beauty, hair, spa, vet, apm, diet, drivingschool |
| `odv_odeme_hatirlatma`, `odv_odeme_alindi` | utility | gym, rentacar, parking, diet, drivingschool |
| `odv_uyelik_bitis` | utility | gym, spa, hair (paket) |
| `odv_dogrulama_kodu` | authentication | müşteri portalı olan ürünler |
| `odv_kampanya_*` | marketing | kiracı panelden açarsa; İYS onayı şart |

Uyum ürünlerinin (fgas, machine-ce, food-label, fire-safe vb.) müşterileri işletmeler. Onlar için WhatsApp ihtiyacı düşük; sıranın sonuna bırakılabilir.

## 6. Veri modeli (D1)

Webhook trafiği yüksek ve her olayın işlenmesi gerekir. Tablolar Firestore'a değil D1'e (`OPS_DB`) konacak.

| Tablo | Anahtar | İçerik |
|---|---|---|
| `wa_accounts` | `waba_id` | `tenant_id`, `business_id`, şifreli token, token tipi ve süresi, ödeme yöntemi var mı, durum, bağlanma şekli (yeni/coexistence) |
| `wa_numbers` | `phone_number_id` | `waba_id`, `tenant_id`, `branch_id`, görünen numara ve ad, kalite, mesajlaşma limiti, durum, şifreli PIN, hangi ürünlerin kullandığı |
| `wa_templates` | `waba_id + name + language` | Meta template ID'si, kategori, durum, kalite, ret sebebi, kütüphane sürümü |
| `wa_messages` | yerel ID | kiracı, ürün, numara, alıcı, `wamid`, şablon, durum (asla geri alınmaz), ücret kategorisi, hata kodu |
| `wa_contacts` | `phone_number_id + wa_id` | son gelen mesaj zamanı (24 saat penceresi), opt-in ve opt-out bilgisi |
| `wa_webhook_events` | olay anahtarı | tekrarlanan olayları ayıklamak için kısa süreli kayıt |

**Firestore maliyeti:**
- Bugün beauty'de gelen her mesaj Firestore'da 1 yazma (inbox) ve 2 okuma (numara eşlemesi + şube) yapıyor.
- Yeni tasarımda webhook yolu **sıfır Firestore okuması** yapar; eşleme ve kayıt D1'de.
- Gönderimde ürün kendi verisini zaten okuyor; WhatsApp katmanı Firestore'a ek okuma eklemez.
- Beauty'nin `beautyWhatsappNumbers` koleksiyonu taşındıktan sonra silinir.

**Token şifreleme:** `src/modules/payments/key-vault.ts` içindeki AES-256-GCM yapısı ortak bir yere alınıp yeniden kullanılır. Anahtar ayrı bir Worker secret'ı olur: `WHATSAPP_TOKENS_ENC_KEY`.

## 7. Uygulama fazları

Sürüm notu: Önce D1 migration'ı, sonra Worker; önce API, sonra paneller.

| Faz | İş | Bağımlı olduğu |
|---|---|---|
| **0. Meta hazırlığı** | [Bölüm 8](#8-senin-yapacakların)'deki işler. En uzun süren kısım; hemen başlamalı. | Sen |
| **1. Ortak çekirdek** | `src/modules/platform/whatsapp` modülü: D1 migration, Graph istemcisi (tek sürüm ayarı, hata kodu eşleme, zaman aşımı), token kasası, tek webhook ucu (imza, hızlı 200, tekrar ayıklama, kiracı/ürün yönlendirme). Mevcut `/beauty/whatsapp/webhook` yeni uca yönlendirilir. | Yok; test numarasıyla geliştirilebilir |
| **2. Bağlantı** | `connect.odivon.com/whatsapp` sayfası, `POST /whatsapp/connections` (token alma, abonelik, kayıt, kontrol), bağlantıyı kaldırma, günlük sağlık cron'u (token, numara durumu, kalite, ödeme yöntemi). | Faz 1 + Meta'dan `config_id` |
| **3. Gönderim** | `whatsapp.send()`: şablon kütüphanesi ve otomatik oluşturma, 24 saat penceresi, opt-in/opt-out, SMS'e düşme (mevcut SMS adaptörleri), kuyruk ve yeniden deneme (`130429`, `131056`), durum webhook'ları. | Faz 1 |
| **4. Taşıma** | Beauty AI asistanı yeni modüle geçer (elle `phone_number_id` girme kalkar). Satış kanalı Odivon'un kendi hesabı olarak aynı tablolara girer. | Faz 2–3 |
| **5. Ürün dalgaları** | 1. dalga: beauty, hair, spa, vet, apm (randevu). 2. dalga: gym, diet, drivingschool, rentacar, parking (ödeme ve üyelik). 3. dalga: kalan ürünler, ihtiyaç varsa. | Faz 3 |
| **6. Panel** | Ortak bir WhatsApp ayarları bileşeni: bağlantı durumu, numara kalitesi, şablon durumları, mesaj geçmişi, kullanım ve tahmini maliyet. Beauty'de gelen kutusu. | Faz 2–3 |

**Altyapı uyarısı:** Prod Worker Free planda istek başına 10 ms CPU sınırı var ve list uçlarında zaten aşılıyor. Webhook ucu imzayı kontrol edip olayları D1'e yazmalı ve hemen 200 dönmeli; asıl işleme arka planda (`waitUntil` ya da Cloudflare Queues) yapılmalı. Meta, başarısız teslimatı 7 gün boyunca tekrar dener, ama sürekli 503 alan bir webhook uyarıya yol açar. Toplu gönderim başladığında Workers Paid plan pratikte gerekli olacak.

## 8. Senin yapacakların

> **Vergi numarası (17 Aralık 2026):** Henüz kayıtlı bir işletme ve vergi levhası yok.
> Meta'nın Tech Provider sayfasına göre işletme doğrulaması bitmeden App Review başlayamaz. App Review olmadan da müşteriler kendi hesaplarını bağlayamaz.
> Bu yüzden şahıs şirketi açılıp vergi levhası alınana kadar sadece geliştirme ve test yapılabilir: test numarası, Odivon'un doğrulanmamış hesabı ve uygulamada rolü olan kişiler.

Sıra önemli: ilk üç madde App Review'dan önce bitmeli.

1. **Meta işletme portföyü doğrulaması** ([Business Settings > Security Center](https://business.facebook.com/latest/settings)):
   - Ticaret unvanı, adres ve telefon, vergi levhası ve ticaret sicil kaydıyla birebir aynı olmalı.
   - `odivon.com` alan adı portföyde doğrulanmalı (DNS TXT kaydı).
   - Web sitesinde şirket unvanı ve iletişim bilgisi görünmeli.
2. **Yasal sayfalar:** `odivon.com` üzerinde gizlilik politikası, kullanım şartları ve veri silme talimatı sayfası. Gizlilik politikasında WhatsApp ve Meta'ya veri aktarımı geçmeli.
3. **Meta uygulaması:** Varsa beauty için kullanılan mevcut uygulama, yoksa yeni bir "Odivon" uygulaması. Kullanım senaryosu **Connect with customers through WhatsApp**, doğrulanmış portföye bağlı. Simge, kategori ve gizlilik politikası adresi girilmiş olmalı.
   Mevcut uygulamada beauty için kullanılan numaranın hangi hesapta olduğunu da not et; taşımada lazım olacak.
4. **Odivon'un kendi numarası:** Satış ve destek için Odivon'un WhatsApp hesabı ve numarası. Görünen ad "Odivon". Ödeme yöntemi tanımlı olmalı.
5. **App Review:** Faz 1 ve 2 test numarasıyla çalışır hale gelince iki video çekilecek: mesaj gönderimi ve şablon oluşturma. Kodu ben hazırlarım, kaydı sen yaparsın. İstenen izinler: `whatsapp_business_messaging` ve `whatsapp_business_management`, Advanced access.
6. **Tech Provider kaydı ve Embedded Signup yapılandırması:** App Dashboard > WhatsApp > **Embedded Signup Builder**. Facebook Login for Business yapılandırmasını oluştur ve **Configuration ID**'yi bana ver. Coexistence'ı aç. İzinli alan adına `connect.odivon.com` ekle.
7. **Webhook:** App Dashboard > WhatsApp > Configuration.
   - Callback URL: `https://<prod-api>/api/v1/whatsapp/webhook`.
   - Abone olunacak alanlar: `messages`, `message_template_status_update`, `message_template_quality_update`, `template_category_update`, `account_update`, `phone_number_quality_update`.
8. **Worker secret'ları:** `META_APP_ID`, `META_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `META_ES_CONFIG_ID`, `WHATSAPP_TOKENS_ENC_KEY` (32 bayt, base64), `META_GRAPH_API_VERSION`.
9. **Uygulamayı Live moda al.**
10. **İş kararları:**
    - Kiracıdan WhatsApp için ayrıca ücret alınacak mı, yoksa paketlere mi dahil olacak? Meta ücreti müşterinin kendi kartından çekilir; senin fiyatın sadece hizmet bedeli.
    - İlk dalgada hangi ürünler olsun?
    - Kiracı sözleşmesine ve aydınlatma metnine WhatsApp maddesi (avukatla).
11. **Müşteri yardım sayfası:** Kiracıların bağlanırken göreceği adımlar (Facebook hesabı, portföy, numara doğrulama, ödeme yöntemi ekleme). Metnini ben yazabilirim.

## 9. Açık sorular

- **Business token süresi:** Belgelerde yazmıyor; ilk bağlantıda `debug_token` ile görülecek.
- **200 müşteri sınırı için Access Verification:** Meta'nın iki sayfası çelişiyor; panelde görülecek.
- **Aynı numaranın birden çok kiracıda kullanımı:** Bir numara tek bir kiracıya bağlanır. Aynı işletmenin birden çok şubesi varsa her şube için ayrı numara ya da tek numaranın şubelere yönlendirilmesi gerekir; ürün bazında karar verilmeli.
- **Multi-Partner:** Müşteri numarasını başka bir sağlayıcıyla (başka bir CRM) de kullanıyorsa Meta'nın çok ortaklı yapısı devreye girer. İlk sürümde desteklenmeyecek.
