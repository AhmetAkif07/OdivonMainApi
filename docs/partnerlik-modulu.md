# Odivon Satış Ortaklığı Programı — MainApi modülü

Kod: `src/modules/partners/`. Program kurgusu (iş tarafı) ayrı bir dokümanda; bu dosya teknik referanstır.

## Kurallar (varsayılanlar)

| Ayar | Varsayılan | Nerede değişir |
| --- | --- | --- |
| Pay oranı | %25, net tahsilat üzerinden, abonelik sürdükçe | `PATCH /platform/partners/settings` (`rate`) |
| KDV | %20 dahil kabul edilir; net = tutar / 1,20 | `vatRate` |
| Bekleme | Ödemeden 30 gün sonra hak edilir | `holdDays` |
| Hakediş alt limiti | 500 TL (50.000 kuruş); altı devreder | `minPayoutKurus` |
| Kod girme süresi | Kayıttan sonraki 14 gün | `claimWindowDays` |
| Askı | Pay kaydedilir ama hakediş oluşturulmaz; askı kalkınca sonraki dönemde ödenir | Kodda (`earnsCommission`, `createPayouts`) |
| Fesih sonrası | Olağan fesihte 6 ay daha pay; ihlalde hemen durur, açık hakedişler silinir ve ödenmemiş tüm paylar iptal | Kodda (`POST_TERMINATION_MONTHS`) |

Ayarlar `platformSettings/partnerProgram` dokümanında; yoksa `DEFAULT_PARTNER_SETTINGS` kullanılır. Oran, işletme satış ortağına bağlandığında `partnerReferrals/{tenantId}.rate` alanına yazılır ve o işletmenin tüm ödemelerinde kullanılır; panelden yapılan oran değişikliği yalnız sonradan bağlanan işletmelere uygulanır (sözleşme `ptr:pay`, `ptr:degisiklik`). Bu alan olmadan kaydedilmiş eski eşleşmelerde oran ilk ödemede sabitlenir.

Sözleşme sürümü `PARTNER_CONTRACT_VERSION` (`2027-01`). Sürüm değişince panel satış ortağından yeniden onay ister; her onay `partners/{id}.contractAcceptances` listesine sürüm ve tarihle eklenir. Yeniden onay verilene kadar kod çalışmaya devam eder ve eski sürüm geçerlidir.

## Akış

1. `POST /public/partners/applications` — odivon.com/partnerlik formu. KVKK onayı zorunlu; aynı e-postayla açık başvuru varsa yeni kayıt açılmaz ama yanıt aynıdır.
2. Yönetici onayı (`POST /platform/partners/applications/:id/approve`): Firebase kullanıcısı (varsa mevcut olan), `partners` kaydı, `partnerCodes/{kod}` ve şifre belirleme e-postası.
3. Partner panelde sözleşmeyi onaylar (`POST /partners/me/contract/accept`). Kod ancak bundan sonra geçerlidir.
4. İşletme sahibi kayıttan sonraki 14 gün içinde kodu girer (`POST /partners/attribution/claim`). Ürün uygulamaları URL'deki `ref` değerini `source: "link"` ile gönderir.
5. Canlı (`mode: live`) bir SaaS ödemesi aboneliği aktifleştirince `PaymentsService.onSaasActivated` kancası `PartnerCommissionService.recordPayment` çağırır; komisyonun kimliği ödeme oturumu kimliğidir, aynı ödeme ikinci kez yazılmaz.
6. Ay sonunda yönetici `POST /platform/partners/payouts { period }` ile hakedişleri oluşturur; finans ödemeyi sistem dışında yapar ve `POST /platform/partners/payouts/:id/paid` ile işaretler.
7. İade: `POST /platform/partners/commissions/:id/cancel`. Ödenmemiş komisyon iptal olur; ödenmiş olan için `<id>_reversal` kimlikli negatif bir kayıt açılır ve sonraki hakedişten düşer.

## Şifre bağlantıları

Satış ortakları için Firebase'in kendi şifre e-postası ve sayfası kullanılmaz. `PartnerPasswordService` tek kullanımlık bağlantı üretir; e-postalar `MailService.sendPartnerMail` ile info@odivon.com adresinden, `shared/mail/partner-templates.ts` şablonuyla gider.

- Onay e-postasındaki bağlantı 7 gün, "Şifremi unuttum" bağlantısı 1 saat geçerlidir.
- Şifre belirlenince satış ortağının açık bütün bağlantıları silinir. Hesabın e-postası değişmişse eski bağlantı çalışmaz.
- Bir satış ortağına dakikada en fazla bir, aynı anda en fazla beş açık yenileme bağlantısı gider.
- Aynı e-postayla zaten şifreli bir Odivon hesabı varsa onay e-postası şifre istemez, doğrudan panele yönlendirir.

## Uçlar

Yanıtlar her uçta `{ success, data, meta }` zarfındadır.

| Yöntem ve yol | Yetki | Açıklama |
| --- | --- | --- |
| `POST /public/partners/applications` | Yok (IP başına 10 dk'da 3) | Başvuru |
| `GET /public/partners/codes/:code` | Yok | `{ valid }` |
| `POST /public/partners/password/request` | Yok (IP başına 15 dk'da 5) | `{ email }`: şifre yenileme e-postası; yanıt her adres için aynı |
| `POST /public/partners/password/check` | Yok | `{ token }` → `{ valid, purpose, name, email }` |
| `POST /public/partners/password/complete` | Yok (IP başına 15 dk'da 10) | `{ token, password }`; geçersiz bağlantı 410 `PARTNER_LINK_INVALID` |
| `GET /partners/attribution` | İşletme owner/admin | Bağlı partner |
| `POST /partners/attribution/claim` | İşletme owner | `{ code, source? }` → `{ claimed, partner? , reason? }` |
| `GET /partners/me` | Partner | Profil, bağlantı, sözleşme, program kuralları, bakiyeler |
| `GET /partners/me/customers` | Partner | Getirilen işletmeler (ad, modüller, plan, durum) |
| `GET /partners/me/commissions` | Partner | Komisyonlar (`status`: pending, available, paid, cancelled) |
| `GET /partners/me/payouts` | Partner | Hakedişler |
| `POST /partners/me/contract/accept` | Partner | Sözleşme onayı |
| `GET /platform/partners/applications?status=` | Platform admin | Başvurular |
| `POST /platform/partners/applications/:id/approve` | Platform admin | Onay |
| `POST /platform/partners/applications/:id/reject` | Platform admin | `{ reason }` |
| `GET /platform/partners` | Platform admin | Partnerler + `customerCount`, `earnedKurus`, `openKurus`, `paidKurus` |
| `GET /platform/partners/:id` | Platform admin | Partner, müşteriler, komisyonlar, hakedişler |
| `PATCH /platform/partners/:id/status` | Platform admin | `{ status, reason, breach? }` |
| `GET` / `PATCH /platform/partners/settings` | Platform admin | Program ayarları |
| `GET /platform/partners/commissions?partnerId=&status=` | Platform admin | Komisyonlar |
| `POST /platform/partners/commissions/:id/cancel` | Platform admin | `{ reason }` |
| `GET /platform/partners/payouts?partnerId=&status=` | Platform admin | Hakedişler |
| `POST /platform/partners/payouts` | Platform admin | `{ period: "YYYY-MM" }` |
| `POST /platform/partners/payouts/:id/paid` | Platform admin | `{ reference }` |

Yönetici işlemlerinin tümü `platformAuditLogs`'a `targetType: partner` ile yazılır. Postman koleksiyonu: `postman/Odivon-Partners.postman_collection.json`.

## Koleksiyonlar

| Koleksiyon | Doküman kimliği | İçerik |
| --- | --- | --- |
| `partnerApplications` | otomatik | Başvuru, durum, değerlendiren |
| `partners` | otomatik | Partner, `uid`, `code`, durum, `commissionUntil`, sözleşme sürümü |
| `partnerCodes` | kod | `partnerId` |
| `partnerPasswordLinks` | token'ın SHA-256 özeti | Şifre bağlantısı: `partnerId`, `email`, `purpose`, `expiresAt` |
| `partnerReferrals` | tenantId | Hangi partnere bağlı, ilk/son ödeme |
| `partnerCommissions` | ödeme oturumu kimliği | Tutar, net, oran, pay, `availableAt`, durum, `payoutId` |
| `partnerPayouts` | `<partnerId>_<YYYY-MM>` | Komisyon listesi, toplam, ödeme referansı |

Hepsi kök koleksiyondur ve yalnız MainApi (Admin SDK) erişir.

## Ortam değişkenleri

- `PARTNER_NOTIFICATION_EMAIL`: yeni başvuru bildirimi (yoksa `SALES_NOTIFICATION_EMAIL`).
- `PARTNER_APP_URL`: partner paneli (varsayılan `https://partner.odivon.com`), şifre bağlantıları `<adres>/sifre-belirle?kod=…` sayfasını açar.
- `ODIVON_SITE_URL`: partner bağlantısının sitesi (varsayılan `https://odivon.com`; bağlantı `/urunler?ref=KOD`).

## Açık konular

- Paket fiyatlarının KDV dahil olduğu varsayıldı; finans teyidi gerekiyor.
- Satış ekibiyle çakışma kuralı (CRM'de son 30 günde aktif görüşme) henüz otomatik değil; yönetici komisyon iptaliyle uygular.
- Partner sözleşmesi örnek maddeleri `platform/contracts/contract-samples.ts` içinde (`ptr:*`); yayından önce hukuk incelemesi gerekir.
