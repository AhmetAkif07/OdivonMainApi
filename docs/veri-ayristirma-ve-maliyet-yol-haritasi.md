# OdivonMainApi — 5 Katmanlı Veri Ayrıştırma, Maliyet Düşürme ve Uygulama Yol Haritası

**Tarih:** 3 Aralık 2026  
**Kapsam:** `OdivonMainApi` (Cloudflare Workers), `odivon-main-api-a2095` (Firebase/Firestore), `OdivonAI` ve 28 `Odivon*` istemci uygulaması  
**Hedef:** Kullanıcı ekranlarındaki hiçbir işlevi (sütun filtreleme, Türkçe arama, canlı turnike/otopark izleme, anlık bildirim/sohbet, yetki iptali, raporlar) bozmadan; veriyi doğru katmanlara paylaştırarak **aylık toplam altyapı maliyetini ~\$5 bandında sabit tutmak** ve Firestore kota kesintilerini kalıcı olarak bitirmek.

---

## 1. İki Analizin Sentezi: PDF Raporu ile Canlı Telemetri Karşılaştırması

Paylaşılan 14 sayfalık *Firestore Kota ve Cloudflare CPU Analiz Raporu* (`wrangler tail` 90 sn canlı yakalama + kod taraması) ile doğrudan Google Cloud Monitoring API'den çekilen **30 günlük canlı üretim metrikleri** ve **28 istemci reposu denetimi** birleştirilmiştir.

### 1.1. PDF Raporunun Yakaladığı Çok Kritik Ek Bulgular (Yol Haritasına Eklendi)
1. **İstek Başına 65 Satır `STREAM:` Log Fırtınası (Workers Logs Kotası Katili):** `google-gax` → `duplexify` → `readable-stream@3.6.2` zincirinde `util.debuglog('stream')` Workers ortamında açık dönüyor. Paid planın aylık 20 milyon log kotasını sadece ~300.000 istekte tüketir ve gereksiz CPU yakar.
2. **Doküman Başına ~0,4 ms Worker CPU Maliyeti:** Tam koleksiyon okuyan bir sorgu hem Firestore kotasını hem de V8 JSON/protobuf çözümleme CPU'sunu aynı anda yakıyor (128 MB Worker bellek sınırına dayanma riski).
3. **Kota Hatasında 9–11 Saniye Duvar Saati ve 3× İstek Çarpanı:** Kota dolduğunda Google istemcisi ~10 sn boyunca yeniden deneme yapıyor; aynı anda `OdivonGYM/edge-agent` hata aldığı için sorgu sıklığını 30 sn'den **10 sn'ye indirerek** kesinti anında trafiği üçe katlıyor (`2.880` → `8.640` istek/gün).
4. **Saha Güvenlik Bulgu Doğrulaması:** `OdivonGYM/edge-agent/serviceAccountKey.json` dosyası diskte mevcut ve `installer/odivon-edge-agent.iss:33` satırındaki `Excludes: "config.json,data\*"` listesinde yer almıyor. Kurulum paketine girmemesi garanti altına alınmalı.

### 1.2. PDF'de "Eksik Veriler" Olarak Kalan Noktaların Gerçek Canlı Rakamları
PDF raporu Cloud Monitoring erişimi olmadığı için 400 üyeli varsayımsal bir salon üzerinden tahmin yürütmüştür. Canlı `gcloud` telemetrisi gerçek tabloyu kesinleştirmiştir:
- **Gerçek Veritabanı Boyutu:** Toplam veri + indeks boyutu yalnızca **157,5 MB** (`165.131.087 byte`), kullanılan bileşik indeks sayısı **75 / 200**.
- **Gerçek Günlük Okuma/Yazma:** Spark planı (`billingEnabled: false`, 50.000 okuma/gün sınırı) kesinleşti. 1 Aralık'ta **57.556**, 2 Aralık'ta **64.779 okuma** yapıldı; okumaların **%93'ü `QUERY`** kaynaklı (ortalama **35,7 belge/sorgu**, pik saatte **182,9 belge/sorgu**).
- **PDF'de Görünmeyen Gerçek Yazma Anomalileri:**
  - `GymAuditInterceptor` hatası yüzünden turnike ajanının her 60 sn'lik `heartbeat` çağrısı `gymAuditLogs`'a yazılıyor (**saatte 60 gereksiz `CREATE`**).
  - Erişilemeyen turnike kapısı her dakika aynı veriyi güncelliyor (**saatte 60 `UPDATE_NOOP`**).
  - 26 Kasım'da turnike log tekrarından **15.478 adet `Commit ALREADY_EXISTS` (HTTP 409)** oluştu.
  - Korumasız `GET /health` ucu `db.listCollections()` çağırdığı için 1 saatte **815 `ListCollectionIds`** üretti.
- **PDF'de Görünmeyen Ek Kod & İstemci Hataları:**
  - `ClientVersionGuard` (`client-version.guard.ts:19`) her HTTP isteğinde tüm `.env` üzerinde **Zod şema doğrulaması** çalıştırıyor.
  - `ValidationPipe` hem `bootstrap.ts` hem `app.module.ts` içinde **iki kez** kayıtlı.
  - `OdivonAI` servisi doğrudan aynı Firestore'a bağlanıp günde **8.640 sorgu (10 sn)** ve **2.880 yazma (30 sn)** üretiyor.
  - `OdivonProHair` ve `OdivonSPA` arka plan sekmelerinde (`document.hidden`) polling'i durdurmuyor; `OdivonPark`, `OdivonDiet` ve `OdivonVetClient` yoğun periyodik sorgu atıyor.

### 1.3. Stratejik Mimari Karar: Neden "Hemen €50–70/ay Çift VPS" Yerine "5 Katmanlı Veri Paylaştırma (\$5/ay)"?
PDF raporunda Cloudflare D1 seçeneği *"tüm sistemi tek D1 veritabanına taşımak (10 GB sınırı, 3–5 ay iş)"* olarak değerlendirildiği için elenmiş ve aylık **50–70 €** maliyetli 2 sunuculu VPS + PostgreSQL önerilmiştir. Oysa **mevcut 157,5 MB veri ölçeğinde ayda 50–70 € sabit sunucu parası ve yedekleme/bakım yükü altına girmeye gerek yoktur:**
- Ana iş verisini (~90 MB) **Firestore**'da tutup,
- Sürekli şişen **Log / Turnike / Audit / Bildirim / Versiyon** verisini zaten ödediğiniz \$5 Cloudflare Workers Paid paketine **ücretsiz dahil olan Cloudflare D1 (5 GB alan, ayda 25 Milyar okuma, 50 Milyon yazma)** katmanına ayırmak,
- Canlı `heartbeat` ve ekran yenilemelerini **Durable Objects + KV** katmanına almak,
- `OdivonAI` araştırma botunu **MongoDB Atlas Free (M0 – 512 MB)** ile ana veritabanından izole etmek,

toplam faturayı **sabit ~\$5/ay** tutarken Firestore okumalarını **%94 oranında düşürür**. VPS + PostgreSQL geçişi iptal edilmez; yalnızca **aylık değişken bulut faturası \$50'ı aştığında** devreye girecek **Faz 4 büyüme adımı** olarak konumlandırılır.

---

## 2. Beş Katmanlı Veri Paylaştırma Mimarisi

```mermaid
flowchart LR
    subgraph Istemciler["İstemciler ve Saha Ajanları"]
        WEB["28 Web ve Mobil Uygulama"]
        AGENT["Turnike ve Otopark Edge Agent"]
        AIBOT["OdivonAI (Bağımsız Node Servisi)"]
    end

    API["OdivonMainApi (Cloudflare Worker - $5/ay)"]

    subgraph Katmanlar["5 Katmanlı Ücretsiz / Dahil Veri Mimarisi (Ek Maliyet: $0)"]
        FS["1. Firestore ($0)\nÇekirdek İş, Üye, Müşteri, Kasa, Randevu (~90 MB)"]
        D1["2. Cloudflare D1 ($0 Dahil)\n5 GB SQL: Turnike, 11x Audit, Bildirim, Zil, OTP, Versiyon"]
        DOKV["3. Durable Objects + KV ($0 Dahil)\nCanlı Heartbeat, WebSocket Push, Guard ve Tablo Cache"]
        AER2["4. Analytics Engine + R2 ($0 Dahil)\n5xx Hata Logları, Trafik Analizi, Fotoğraf/PDF, Yedek"]
        MONGO["5. MongoDB Atlas M0 ($0 Free - 512 MB)\nOdivonAI Kuyruğu, Kazınan Lead JSON, Şablonlar"]
    end

    WEB --> API
    AGENT --> API
    API --> FS
    API --> D1
    API --> DOKV
    API --> AER2
    AIBOT -. "Tekil Sabit TCP Bağlantısı (Ana DB'den İzole)" .-> MONGO
    API -. "Yalnızca Admin Satış Ekranında Okuma" .-> MONGO
```

### Katman Bazlı Gerçek Koleksiyon Dağılımı (`src/shared/firebase/firestore-path.ts`)

| Katman | Kapasite & Ek Maliyet | Taşınacak / Kalacak Gerçek Koleksiyonlar | Mimari Gerekçe |
|---|---|---|---|
| **1. Firestore** *(Ana İş Verisi)* | Günlük 50K okuma / 20K yazma / 1 GB ücretsiz (**\$0 ek**) | `tenants`, `users`, `roles`, `platformAdmins`, `platformContracts`, `saasPayments`, `gymMembers`, `gymPackages`, `gymReceivables`, `gymAccountingEntries`, `gymShopSales`, `gymWalletTx`, `customers`, `patients`, `examinations`, `sales`, `collections`, `cashMovements`, `hairCustomers`, `hairAppointments`, `hairPayments`, `spaCustomers`, `spaAppointments`, `dietClients`, `dietPlans`, `rentCustomers`, `rentVehicles`, `rentContracts`, `drivingSchoolStudents` | İlişkisel/finansal kesinlik gerektiren ama hacmi küçük (~90 MB) çekirdek kayıtlar. Gürültü kalkınca ücretsiz dilimde kalır. |
| **2. Cloudflare D1** *(Log, Turnike, Bildirim, Versiyon)* | **5 GB SQL**, 25 Milyar okuma/ay, 50 Milyon yazma/ay, 30 gün PITR (**\$0 ek — \$5 pakete dahil**) | **Turnike/Otopark:** `gymAccessLogs`, `gymDeviceCommands`, `gymQrTokens`, `parkingDeviceCommands`, `parkingDeviceEvents`<br>**11× Denetim (Audit):** `gymAuditLogs`, `auditLogs`, `hairAuditLogs`, `spaAuditLogs`, `rentAuditLogs`, `drivingSchoolAuditLogs`, `parkingAuditLogs`, `fgasAuditLogs`, `fireSafeAuditLogs`, `foodLabelAuditLogs`, `platformAuditLogs`, `farmActivityLog`, `farmLoginLogs`<br>**Bildirim/Zil/OTP/Mesaj:** `clinicPages`, `gymMemberNotifications`, `hairNotifications`, `rentNotifications`, `saasNotices`, `dietMessages`, `gymMessages`, `gymMemberMessages`, `communicationLogs`, `rentCommunicationLogs`, `*BookingOtps`, `*Idempotency*`<br>**Sürüm:** `versionHistory`, `platformReleases` | Sürekli eklenen (append-only) ve sık sorgulanan veriler. SQL indeksleriyle 1–3 ms yanıt verir; `INSERT OR IGNORE` ile duplikasyon, tek `DELETE` ile eski log temizliği kota yemeden yapılır. *(Gerekirse D1 hesap başına 100.000 ayrı DB desteklediği için `odivon-logs-db` ve `odivon-comms-db` olarak ikiye de bölünebilir.)* |
| **3. Durable Objects + Workers KV** *(Canlı Durum & Önbellek)* | WebSocket Hibernation + 1 GB KV, 10M okuma/ay (**\$0 ek — dahil**) | **Canlı Durum:** `gymAccessAgents.lastHeartbeatAt`, `gymTurnstileGates.lastSeenAt`, `parkingDeviceAgents`, `gymPresence` (`occupancyNow`)<br>**Önbellek:** `TenantGuard` (`users`+`roles`), `SubscriptionGuard` (`tenants`), `ParkingAgentGuard`, `ColumnFilters` versiyonlu liste önbellekleri | Veritabanına dakikalık "hayattayım" yazmasını ve her API isteğindeki 2–4 yetki okumasını sıfırlar; ekranlara 50 ms canlı WebSocket push sağlar. |
| **4. Analytics Engine + Cloudflare R2** *(Telemetri & Dosya)* | 10M veri noktası + **10 GB R2** (\$0 çıkış ücreti) | `odivon_api_traffic` (aktif), `platformErrorLogs`, `files`, `labDocuments`, `gymBodyPhotos`, `gymMemberDocuments`, `hairMedia`, `farmPhotos`, `rentVehicleMedia` + D1/Firestore periyodik yedek arşivleri | 500/kota hatası anında veritabanına yazma yükünü keser; büyük dosyaları sıfır bant genişliği maliyetiyle saklar. |
| **5. MongoDB Atlas Free (M0)** *(AI & Küçük Yardımcı JSON)* | **512 MB** ücretsiz küme (**\$0**) | `aiResearchRuns` (10 sn kuyruk), `aiLeads` (kazınan esnek JSON adaylar), `platformSettings/aiResearchRunner` (30 sn heartbeat), `salesTemplates` / statik şablon ve katalog JSON'ları | `OdivonAI` Cloudflare Worker dışında tekil bir Node.js süreci olduğu için bağlantı fırtınası yaratmaz. AI kazıma trafiğini ana müşteri veritabanından %100 izole eder; 60 günlük TTL indeksiyle 512 MB sınırı aşılmaz. |

---

## 3. Kullanıcı Deneyimini (%100 Ekran İşlevini) Koruma Kuralları

Hiçbir ekranda özellik kısıtlaması yapılmayacaktır; her kurgu değişikliğinin kullanıcı ekranındaki birebir karşılığı şudur:

1. **Excel Tipi Sütun Filtreleri (`ColumnFilters`) ve Türkçe Arama (`q=`):**
   - `column-filters.ts` içindeki çoklu sütun Türkçe alt-dizgi (`.includes()`) araması bozulmayacak.
   - Aktif işletme listeleri (`gymMembers`, `customers`, `hairCustomers` vb.) KV/Worker önbelleğinde `tenant:{id}:{koleksiyon}:v{N}` anahtarıyla tutulacak. Kayıt eklendiği/güncellendiği/silindiği anda `v{N}` artırılarak önbellek yenilenecek. Böylece kullanıcı her harf yazdığında veya sayfa değiştirdiğinde **Firestore okuması 0**, ekran yanıtı **<10 ms** ve sonuç **%100 güncel** olacak.
2. **Canlı Turnike (10 sn), Otopark Bariyeri (2 sn) ve Salon Doluluğu (`occupancyNow`):**
   - Körü körüne sorgulama yerine `TenantLiveHub` Durable Object üzerinden **WebSocket / SSE** push kullanılacak. Kart basıldığı veya plaka okunduğu anda **50 ms içinde** resepsiyon ekranına düşecek; turnike kablosu koptuğunda anında çevrimdışı görünecek.
3. **Diyet Sohbet (8 sn / 30 sn), Veteriner Acil Çağrı Zili (15 sn) ve Kuaför WhatsApp Kutusu (15 sn):**
   - Mesaj ve çağrı tabloları **Cloudflare D1**'e alınacak ve yeni kayıt geldiğinde `TenantLiveHub` üzerinden açık sekmeye sinyal (mobilde FCM Push) gönderilecek. Sekme açık beklerken boş okuma sıfırlanacak, mesaj ekrana anında düşecek.
4. **Anlık Personel Pasife Alma / Yetki Değişimi ve PayTR Abonelik Açılışı:**
   - Guard önbelleği "süre dolana kadar bekle" mantığıyla değil, **Olay Tetiklemeli Silme (Event Invalidation)** ile çalışacak: personel rolü/durumu değiştiği veya PayTR ödemesi onaylandığı saniyede ilgili önbellek anahtarı silinerek değişiklik anında geçerli olacak.
5. **Yönetici Dashboard Kartları ve Raporlar:**
   - Binlerce satırı indirip toplamak yerine Firestore `count()` / `sum()` sunucu agregasyonları ve yazma anında güncellenen `gymStats` sayaç dokümanları kullanılacak; ekrandaki sayılar kuruşu kuruşuna aynı kalacak.

---

## 4. Aşamalı Uygulama Yol Haritası (Yapılacaklar Listesi)

### Faz 0 — Acil Kesinti Durdurma, Güvenlik ve Saf Hata Temizliği *(Gün 1 · 3–4 Saat)*
*Amaç: Mimariye dokunmadan kesintiyi bugün durdurmak, CPU/log hatalarını kapatmak ve günlük okumayı anında %75+ düşürmek.*

- [ ] **0.1. Firebase Blaze + Bütçe Kalkanı:** `odivon-main-api-a2095` projesini Blaze planına geçirin; Google Cloud Billing üzerinde **\$10, \$25 ve \$50** eşikli e-posta/bildirim alarmları tanımlayın.
- [x] **0.2. Worker `STREAM:` Log Fırtınasını Susturma (65 log/istek → 0):**
  - `OdivonMainApi/worker/quiet-debuglog.mjs` dosyası oluşturup `node:util` içindeki `debuglog` fonksiyonunu `'stream'` için no-op yapın ve `worker/index.mjs` dosyasının **1. satırında** (`firestore-startup.mjs`'ten önce) import edin; `wrangler tail` ile `STREAM:` satırlarının kesildiğini doğrulayın.
  - `src/shared/logger/logger.module.ts` içinde `pino-http` otomatik istek loglamasını başarılı `2xx/3xx` isteklerde kapatıp yalnızca `4xx/5xx` ve yavaş isteklere (>2000 ms) indirin (trafik zaten `odivon_api_traffic` Analytics Engine'e yazılıyor).
- [x] **0.3. Cloudflare Worker CPU Bug'larını Kapatma:**
  - `src/shared/http/client-version.guard.ts:19`: Her istekte çalışan `const config = loadConfiguration();` satırını `if (this.minVersion === undefined)` bloğunun **içine** taşıyın (her istekte Zod şema doğrulamasını bitirir).
  - `src/bootstrap.ts:54-60` ve `src/app.module.ts:72-79`: İki kez tanımlanmış global `ValidationPipe`'tan birini kaldırın (`class-transformer` + `class-validator` yükünü yarıya indirir).
  - `worker/firestore-startup.mjs`: Firestore istemci ayarlarında `RESOURCE_EXHAUSTED` (kod 8) için 10 saniyelik otomatik retry davranışını kapatın (hızlı hata dönerek Worker duvar saatini korur).
- [x] **0.4. Boş Yazma ve Sağlık Kontrolü Hatalarını Kapatma:**
  - `src/modules/gym/audit/gym-audit.interceptor.ts:54`: `if (!user || user.userId.startsWith('agent:') || !classPath.startsWith('gym')) return next.handle();` kontrolü ekleyin ve `gym-audit.spec.ts` testini `currentUser` ile güncelleyin (**saatte 60 gereksiz `gymAuditLogs` CREATE biter**).
  - `src/modules/gym/access/access-agents.service.ts:381-389`: `device.reachable === false` olduğunda kapının önceki `lastError` değeri değişmediyse `batch.update(gateRef, ...)` satırını atlayın (**saatte 60 `UPDATE_NOOP` biter**).
  - `src/shared/health/health.controller.ts:15`: `GET /health` içinden `await this.firebase.db.listCollections()` çağrısını kaldırın (gerekirse ayrı, önbellekli `/health/ready` ucu açın — **saatte 815 `ListCollectionIds` patlaması biter**).
  - `src/shared/errors/global-exception.filter.ts:73`: `isQuotaExceeded(exception)` doğruysa Firestore `platformErrorLogs`'a yazmayı denemeyin.
- [x] **0.5. Sporcu Mobil Uygulaması Okuma Patlamasını Kapatma (`mobile.service.ts`):**
  - `src/modules/gym/mobile/mobile.service.ts:75-80` (`home()`) ve diğer mobil uçlardaki (`:204`, `:330`, `:361`, `:438-440`, `:842-844`, `:897-899`) tüm `this.store.list(...)` çağrılarını `this.store.listBy(..., 'userId', userId)` ve `this.store.listRecentBy(..., 'userId', userId, 30)` ile değiştirin; `firestore.indexes.json` içine `(userId, createdAt DESC)` bileşik indeksini ekleyin.
- [x] **0.6. İstemci Gizli Sekme ve Ajan Retry Düzeltmeleri:**
  - `OdivonProHair` (`notification-center.ts:108`, `whatsapp-assistant.ts:338`) ve `OdivonSPA` (`data-refresh.service.ts:15-17`) zamanlayıcılarına `document.visibilityState === 'visible'` şartı ekleyin.
  - `OdivonGYM/edge-agent` (`src/runtime.js`): API `503` veya ağ hatası döndüğünde 10 sn'ye düşmek yerine üssel bekleme (`30s → 60s → 120s → maks. 300s`) uygulayın.
- [ ] **0.7. Saha Kurulum Güvenliği:**
  - `OdivonGYM/edge-agent/serviceAccountKey.json` dosyasını yerel diskten kaldırın ve `OdivonGYM/edge-agent/installer/odivon-edge-agent.iss:33` satırındaki `Excludes` listesini `"config.json,data\*,serviceAccountKey.json,*firebase*.json,*.pem"` olarak güncelleyin.

---

### Faz 1 — Önbellek Katmanı, Agregasyon ve Sorgu Koruması *(Gün 2–5)*
*Amaç: Her istekteki Guard okumalarını sıfırlamak, `ColumnFilters` aramasını koruyarak tam koleksiyon okumalarını bitirmek.*

- [x] **1.1. Guard Önbellekleme + Anlık İptal (`Workers KV` + Isolate LRU):**
  - `wrangler.jsonc` içine `CACHE_KV` (`kv_namespaces`) bağlayın.
  - `TenantGuard` (`users/{uid}` + `roles`), `SubscriptionGuard` (`tenants/{id}`), `PlatformAdminGuard` (`platformAdmins/{uid}`) ve `ParkingAgentGuard` (`parkingAgentIndex` + şeritler) sonuçlarını isolate belleğinde 60 sn, KV'de 5 dk önbellekleyin.
  - Kullanıcı rol/durum güncelleme, silme ve PayTR abonelik onay servislerine `invalidateAuthCache(uid / tenantId)` çağrısı ekleyin; `FirebaseAuthGuard` içine kısa süreli (60 sn) SHA-256 token-hash → decoded JWT önbelleği koyun.
- [x] **1.2. `ColumnFilters` İçin Versiyonlu Tablo Önbelleği ve `trash` Deseni:**
  - Orta ölçekli varlık listelerinde (`gymMembers`, `customers`, `patients`, `hairCustomers`, `spaCustomers`) versiyonlu KV/Cache sarmalayıcısı (`tenant:{tid}:{col}:v{ver}`) kurun; yazma/silme işlemlerinde versiyon sayacını artırın.
  - Yeni silinen kayıtlarda aynı koleksiyonda `deletedAt` tutmak yerine kaydı `tenants/{tid}/trash` koleksiyonuna taşıyan yardımcıya geçin (bileşik indeks ihtiyacını azaltır).
  - *Uygulama notu (2026-12-05, `gymMembers`):*
    - **Ölçüm:** Firestore tablosuna göre 257 üyeli salonda 29.806 üye okuması vardı; bu, bütün listenin yaklaşık 116 kez okunması demek. Nedeni: panelde yaklaşık 20 ekran her açılışta bütün üyeleri ayrı ayrı çekiyordu ve her arama sunucuda bütün koleksiyonu tarıyordu.
    - **Çözüm:** KV yerine panel tarafında tek liste. OdivonGYM'deki `MemberCacheService` listeyi sekme başına bir kez yükler; ekranlar aynı listeyi paylaşır; arama tarayıcıda yapılır.
    - **Değişen üyeler:** sonraki tazelemeler yalnızca değişenleri ister (`GET /gym/members/changes?since=`, `updatedAt >= since`, silinenler dahil; değişiklik yoksa yaklaşık 1 okuma). Liste 6 saatte bir baştan yüklenir.
    - **Gizlilik:** kişisel veri tarayıcı deposuna yazılmıyor, liste yalnızca bellekte.
    - **Index:** dashboard sayımları için gereken 4 `gymMembers` bileşik index'i canlıda yoktu, bu yüzden sayımlar her seferinde bütün üyeleri okuyordu. `firebase deploy --only firestore:indexes` ile yüklenmeli.
  - *Uygulama notu (2026-12-05, ürün / satış / muhasebe ve 100 kayıt sınırı):*
    - **Sorun:** panel listeleri tek sayfa (100 kayıt) alıyordu; ilk 100'ün dışındaki kayıt aramada, sayıda ve toplamda yoktu (muhasebede 265 kayıt vardı). Sunucu her sayfada bütün koleksiyonu okuyordu.
    - **Sayfalama:** `GymStore.page()` artık sıralı sorguyla (`createdAt desc, __name__ desc`, `startAfter`) yalnızca sayfanın kayıtlarını okur; panel `allPages()` ile bütün sayfaları çeker. Bütün sayfalar yaklaşık kayıt sayısı kadar okuma tutar. `createdAt`'i olmayan belge varsa (2 count sorgusu, 10 dk hatırlanır) eski tam okuma kullanılır.
    - **Ortak liste:** ürünler, satışlar ve muhasebe kayıtları da üyeler gibi panelde tek kopya (`ListCache`): sekme başına bir kez yüklenir; ekran açılınca (son kontrolden 5 sn sonra) ve kendi yazmamızdan sonra yalnızca değişenler istenir (`GET /gym/shop/products/changes`, `/gym/shop/sales/changes`, `/gym/accounting/changes`).
    - **Beklenen etki:** ürünlerde günlük yaklaşık 2.000 okuma, ilk yükleme (46) + açılış başına yaklaşık 1 okumaya iner; muhasebe açılış başına 265 yerine sekme başına bir kez 265, sonra açılış başına yaklaşık 1. Canlıda ölçülmedi.
    - **Kalan:** sunucuda bu koleksiyonları baştan okuyan raporlar (`reports.service` satış/finans özetleri, `daily-close`, `stock.service` productMap, `mobile.service`) 1.3 kapsamında.
- [x] **1.3. Dashboard, Rapor ve Cron Optimizasyonu:**
  - `src/modules/gym/reports/reports.service.ts`: `dashboard()` ve `branchReport()` içinde tam üye/satış/muhasebe okumalarını tarih aralığı + Firestore `.count()` / `.sum()` agregasyonları ve `gymStats` dokümanıyla değiştirin; sonucu 5 dk önbellekleyin.
  - `src/modules/gym/reminders/reminders.service.ts:208-234`: Günlük cron'da `gym tenants` sorgusunu tek sefer çalıştırıp 3 işe ortak verin; üyeleri `membershipEndsAt` penceresiyle, alacakları `status == 'open'` ile sınırlandırın.
  - `src/modules/hair/jobs/hair-jobs.service.ts:104`: `expirePackages()` işini saatlik cron'dan günlük cron'a taşıyın.
  - *Uygulama notu (2026-12-06, GYM tam okumaları):*
    - **Raporlar:** dashboard ve şube raporu `gymStats` hazırsa zaten sayaçlardan okuyor; tam okuma yalnızca sayaçlar kurulurken yedek yol.
    - **Mobil uygulama:** üye ekranları (ana sayfa, antrenman, ölçüm, foto, randevu, ders, ödemeler, beslenme, su, rozet, mesaj) salonun bütün kayıtlarını okuyup üyeninkini süzüyordu; artık `listBy(userId)` ile yalnızca o üyenin kayıtları okunuyor. Dersler ekranı yalnızca bugünden sonraki rezervasyonları, duyurular yalnızca aktif kampanyaları, mesajlar yalnızca o konuşmayı okuyor.
    - **Gün sonu:** yalnızca o günün muhasebe kayıtları (`entryDate`, yoksa `createdAt` aralığı; string ve Timestamp) ve o günün / son 30 kapanış okunuyor. **Gider analizi:** istenen aralık + 6 aylık trend. **Gün sonu listesi:** en yeni `limit` kapanış.
    - **Diğer:** stok siparişi yalnızca ilgili ürünleri id ile okuyor; alacaklar üye/durum filtresiyle; PT çakışma kontrolü yalnızca o antrenörün randevularıyla; günlük "gelmedi" işi yalnızca `booked` rezervasyonlarla.
    - **Arama:** panel ve sunucu üye araması ortak kural (`search-text.ts`): Türkçe karakter ve harf duyarsız, kelimeler sırasız, telefon yalnızca rakamla.
- [x] **1.4. Kalıcı ESLint Koruması:**
  - `eslint.config.mjs` içine yeni kodda `store.list(`, `listUndeleted(` ve `paginateInMemory(` kullanımını uyaran/engelleyen kural ekleyin.

---

### Faz 2 — Cloudflare D1, Analytics Engine ve R2 Ayrıştırması *(Hafta 2–3)*
*Amaç: Sürekli büyüyen 35+ log, turnike, audit, bildirim ve versiyon koleksiyonunu Firestore'dan tamamen çıkarıp ücretsiz Cloudflare D1 SQL katmanına almak.*

- [x] **2.1. Cloudflare D1 Kurulumu (`odivon-ops-db`):**
  - `npx wrangler d1 create odivon-ops-db` ile veritabanını oluşturup `wrangler.jsonc` içine `d1_databases` (`binding: "OPS_DB"`) olarak ekleyin.
  - Temel indeksli SQL tablolarını oluşturun:
    ```sql
    CREATE TABLE IF NOT EXISTS access_logs (
      tenant_id TEXT NOT NULL,
      id TEXT NOT NULL,
      user_id TEXT,
      gate_id TEXT,
      direction TEXT,
      status TEXT,
      card TEXT,
      created_at TEXT NOT NULL,
      payload_json TEXT,
      PRIMARY KEY (tenant_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_access_tenant_date ON access_logs(tenant_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_access_tenant_user ON access_logs(tenant_id, user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS audit_logs (
      tenant_id TEXT NOT NULL,
      module TEXT NOT NULL,
      id TEXT NOT NULL,
      actor_id TEXT,
      action TEXT NOT NULL,
      target_id TEXT,
      created_at TEXT NOT NULL,
      diff_json TEXT,
      PRIMARY KEY (tenant_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_audit_tenant_mod_date ON audit_logs(tenant_id, module, created_at DESC);

    CREATE TABLE IF NOT EXISTS notifications (
      tenant_id TEXT NOT NULL,
      module TEXT NOT NULL,
      recipient_id TEXT NOT NULL,
      id TEXT NOT NULL,
      read_at TEXT,
      created_at TEXT NOT NULL,
      body_json TEXT NOT NULL,
      PRIMARY KEY (tenant_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_notif_recipient ON notifications(tenant_id, module, recipient_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS client_versions (
      tenant_id TEXT NOT NULL,
      module TEXT NOT NULL,
      version TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, module)
    );
    ```
- [x] **2.2. Hata Logları ve Versiyon Takibinin Taşınması:**
  - `ErrorLogService` (`src/shared/errors/error-log.service.ts`) kayıtlarını Firestore `platformErrorLogs` yerine D1 `error_logs` tablosuna (veya Analytics Engine'e) yönlendirin.
  - `ClientVersionTrackerService` (`client-version-tracker.service.ts`) yazmalarını D1 `client_versions` `INSERT ... ON CONFLICT DO UPDATE` sorgusuna çevirin.
- [x] **2.3. 11 Modülün Denetim (`*AuditLogs`) Kayıtlarının D1'e Alınması:**
  - `GymAuditService`, `AuditService`, `PlatformAuditService` ve modül içi `*AuditLogs` yazma/listeleme katmanlarını ortak D1 `audit_logs` tablosuna geçirin.
- [x] **2.4. Turnike & Otopark Geçiş Logları ve Cihaz Kuyruklarının D1'e Alınması:**
  - `gymAccessLogs`, `gymDeviceCommands`, `parkingDeviceEvents` ve `parkingDeviceCommands` tablolarını D1'e taşıyın.
  - `AccessAgentsService.events()` içindeki `.create()` duplikasyon kontrolünü D1'de `INSERT OR IGNORE INTO access_logs ...` toplu sorgusuna çevirin (**26 Kasım'daki 15.478 `ALREADY_EXISTS` RPC sorununu sıfır maliyetle çözer**).
- [x] **2.5. Bildirimler, Veteriner Çağrı Zili (`clinicPages`), OTP ve Sohbet Mesajlarının D1'e Alınması:**
  - `clinicPages`, `gymMemberNotifications`, `hairNotifications`, `saasNotices`, `*BookingOtps` ve `dietMessages` koleksiyonlarını D1'e yönlendirin; günlük cron'a tek satırlık `DELETE FROM ... WHERE created_at < ?` saklama politikası (ör. OTP 1 gün, çağrı zili 7 gün, bildirim 90 gün, turnike logu 12 ay) ekleyin.
- [x] **2.6. Dosya/Medya Depolaması için Cloudflare R2 Standartlaştırması:**
  - Firestore dokümanlarına Base64 veya büyük meta yazılmadığından emin olun; tüm fotoğraf/PDF yüklemelerini (`gymBodyPhotos`, `labDocuments`, `hairMedia`, `rentVehicleMedia`) imzalı URL ile R2'de tutun.
  - *Uygulama notu (2026-12-04):*
    - `odivon-media` bucket'ı açıldı: EEUR konumunda, genel erişim kapalı. `wrangler.jsonc` içinde `MEDIA` bağlantısı etkin.
    - Yeni yüklemeler R2'ye yazılıyor; Firestore belgesinde yalnızca `mediaKey` tutuluyor. Dosyalar API üzerinden geri veriliyor, bu yüzden imzalı ya da genel bir R2 adresine gerek yok.
    - Eski yüklemeler Firestore'da kalıyor ve oradan okunmaya devam ediyor.

---

### Faz 3 — Canlı WebSocket Katmanı (`Durable Objects`) ve `OdivonAI` (`MongoDB M0`) İzolasyonu *(Hafta 3–4)*
*Amaç: Dakikalık heartbeat yazmalarını ve 2s–30s istemci polling trafiğini sıfırlamak; AI araştırma botunu ana veritabanından tamamen ayırmak.*

- [x] **3.1. `TenantLiveHub` Durable Object (Canlı Durum + Anlık Push):**
  - İşletme başına tek bir `TenantLiveHub` Durable Object sınıfı (WebSocket Hibernation API ile) tanımlayın.
  - Turnike (`OdivonGYM/edge-agent`) ve otopark (`OdivonPark/edge-agent`) ajanlarının dakikalık `heartbeat` sinyallerini ve `occupancyNow` canlı doluluk sayacını bu nesnenin belleğinde tutun (Firestore/D1'e yalnızca ilk bağlanma ve kopma anında yazın).
  - Resepsiyon canlı turnike ekranı, otopark operasyon ekranı (2 sn polling), veteriner `pager-bell` (15 sn polling), diyet sohbet (8 sn polling) ve kuaför WhatsApp kutusunu (15 sn polling) bu kanaldan gelen anlık olay sinyaline bağlayıp sabit periyotlu polling'i kapatın (yalnızca bağlantı koparsa yedek olarak uzun aralıklı polling çalışsın).
  - *Uygulama notu (2026-12-04):* hub, bilet ucu, heartbeat taşıma ve sinyaller MainApi'de hazır; OdivonGYM turnike ekranı bağlandı. Diğer paneller için istemci sözleşmesi: [`docs/canli-kanal.md`](canli-kanal.md). Kuaför WhatsApp kutusunu yoklayan bir API ucu yok (asistan otomatik yanıtlıyor), bu yüzden onun için sinyal eklenmedi.
- [x] **3.2. `OdivonAI` ve Yardımcı JSON Verilerinin MongoDB Atlas Free (M0 – 512 MB) Katmanına Alınması:**
  - Ücretsiz bir MongoDB Atlas M0 (512 MB, AWS/GCP Frankfurt — Avrupa) kümesi açın.
  - `OdivonAI` (`OdivonAI/src/firestore.ts` ve `worker.ts`) servisini `odivon-main-api-a2095` Firestore yerine tekil sabit `MongoClient` (`maxPoolSize=3`) bağlantısıyla M0 kümesine bağlayın.
  - `aiResearchRuns`, `aiLeads`, `aiResearchRunner` durum belgesi ve küçük statik şablon/katalog JSON verilerini buraya taşıyın; `aiResearchRuns` ve ham kazıma çıktılarına **60 günlük TTL indeksi** (`expireAfterSeconds: 5184000`) ekleyerek 512 MB sınırının asla dolmamasını garanti edin.
  - `OdivonAI` boşta beklerken 10 sn'de bir sorgu atmak yerine, yönetim panelinden yeni araştırma başlatıldığında HTTP webhook ile anında uyandırılmasını sağlayın (yedek kontrol süresini 10 sn'den 5 dk'ya çıkarın).
  - *Uygulama notu (2026-12-04):*
    - **OdivonAI** Mongo'ya geçti (`src/mongo.ts`). Kuyruk sırası `findOneAndUpdate` ile atomik alınıyor. Lead'ler `$setOnInsert` ile yazıldığı için satış hattı (`pipeline`) ezilmiyor. `aiResearchRuns` için `expiresAt` üzerinde 60 günlük TTL indeksi var.
    - Runner yerel makinede, NAT arkasında çalıştığı için webhook yerine **change stream** kullanılıyor: yeni iş kuyruğa düşer düşmez runner uyanıyor. Yedek yoklama 5 dk; change stream koparsa 30 sn.
    - **MainApi'nin satış CRM'i** de `aiLeads` okuyup yazdığı için o da taşındı. Servisler Firestore biçimli `aiStore()` katmanını kullanıyor (`src/shared/ai-data/`). Node'da sürücü doğrudan bağlanıyor. Cloudflare'de bağlantıyı açık tutmak için `AiDataGateway` Durable Object'i kullanılıyor (`AI_DATA` binding): soğuk istek ~1,1 sn, sıcak istek ~70 ms. `MONGODB_URI` tanımlı değilse her şey eskisi gibi Firestore'dan çalışıyor.
    - Statik şablon ve katalog JSON'ları taşınmadı: Firestore'da değil, kodda duruyorlar.
  - **Geçiş sırası (canlıya çıkışta):**
    1. Atlas → *Database & Network Access*: `0.0.0.0/0` ekleyin (Cloudflare'in çıkış IP'leri sabit değil). Yalnızca `odivon_ai` veritabanında `readWrite` yetkisi olan ayrı bir uygulama kullanıcısı açın. İlk kurulumda verilen yönetici şifresini değiştirin.
    2. Çalışan OdivonAI runner'ını durdurun.
    3. `OdivonAI/.env` içindeki `MONGODB_URI` değerini uygulama kullanıcısıyla güncelleyin. Sonra `npm run research -- migrate-mongo --dry-run` ile sayıları görün; ardından `--dry-run` olmadan çalıştırın. Yalnızca eksik belgeleri ekler, tekrar çalıştırmak güvenlidir.
    4. MainApi: `npx wrangler secret put MONGODB_URI` (aynı bağlantı adresi), ardından deploy. Yeni Durable Object için `v2-ai-data` göçü deploy ile birlikte uygulanır.
    5. Runner'ı yeniden başlatın. Firestore'daki eski `aiLeads` ve `aiResearchRuns` belgeleri bir süre yedek olarak kalabilir.

---

### Faz 4 — İzleme ve Gelecek Büyüme Kapısı *(VPS + PostgreSQL Ne Zaman Devreye Girmeli?)*

Faz 0–3 tamamlandığında beklenen üretim değerleri:
- **Günlük Firestore Okuması:** `~64.700` → **`~2.500 – 4.000`** *(50.000 ücretsiz sınırın <%10'u)*
- **Günlük Firestore Yazması:** `~4.200` → **`~400 – 800`** *(20.000 ücretsiz sınırın <%5'i)*
- **Aylık Toplam Bulut Faturası:** **~\$5 / ay** *(Cloudflare Workers Paid sabit ücreti; Firebase \$0, D1/KV/R2 \$0, MongoDB M0 \$0)*

**VPS + PostgreSQL Geçiş Kriteri (Erken Maliyetten Kaçınma Kuralı):**
Aşağıdaki iki koşuldan biri gerçekleşene kadar mevcut sunucusuz yapıda kalın; gerçekleştiğinde PDF raporundaki *Seçenek C* (Cloudflare DNS/WAF önde + Node.js/NestJS Fastify + PostgreSQL 16 + PgBouncer, modül bazlı *strangler* geçişi) başlatılır:
1. Aktif işletme sayısının **100–150+ tenant** bandını aşmasıyla aylık değişken bulut faturasının düzenli olarak **\$40–\$50 / ay** seviyesini geçmesi, **veya**
2. Ürünlerde çoklu tablo `JOIN` / pencere fonksiyonu gerektiren ağır kurumsal muhasebe ve BI raporlarının zorunlu hale gelmesi.
