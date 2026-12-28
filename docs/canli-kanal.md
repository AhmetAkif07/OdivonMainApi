# Canlı kanal (Faz 3.1): panel istemci sözleşmesi

MainApi her işletme için bir `TenantLiveHub` Durable Object'i çalıştırır (`src/live/tenant-live-hub.ts`). Paneller tek bir WebSocket açar ve bu sokete yalnızca **"değişti" sinyali** gelir. Sinyal geldiğinde panel ilgili listeyi her zamanki REST ucundan yeniden okur. Yetki denetimleri REST'te kaldığı için sinyal hiçbir kayıt içermez; yalnızca kimlik ve sayı taşır.

## Bağlanma

1. `POST /api/v1/live/ticket` gövdesi `{ "topics": ["gym.access", "gym.devices"] }`, Firebase oturumuyla gönderilir.
   - Yanıt `{ ticket, expiresAt, topics, path }` olur. Bilet 60 saniye geçerlidir ve tek kullanımlıktır. `topics`, istenenlerden kullanıcının erişebildikleridir.
   - `503`: canlı kanal bu ortamda kapalıdır (yerel API ya da Durable Object yok). Panel yoklamaya devam eder ve yaklaşık 10 dakika sonra yeniden sorar.
   - `403`: istenen konuların hiçbirine erişim yoktur.
2. Panel `wss://mainapi.odivon.com` + `path` adresine bağlanır, yani `/api/v1/live/socket?ticket=…`.
3. İlk mesaj `{"topic":"hello","data":{"topics":[…]}}` olur. Bu mesajdan sonra bağlantı açık sayılır.
4. Bağlantı açık kalsın diye panel 45 saniyede bir `ping` gönderir ve `pong` döner. Bu ping nesneyi uyandırmaz.
5. Bağlantı koparsa panel 1 sn, 2 sn, 4 sn… en çok 60 sn arayla **yeni bilet alarak** yeniden bağlanır. Bilet yeniden kullanılamaz.

## Mesaj biçimi

```json
{ "topic": "gym.access", "data": { "count": 1 }, "at": "2026-12-04T10:00:00.000Z" }
```

## Konular

| Konu | Kim abone olabilir | Ne zaman gelir | Panel ne yapar |
|---|---|---|---|
| `gym.access` | `gym` modülü olan personel | Turnikeden yeni geçiş geldiğinde, resepsiyonda tarama veya ret yapıldığında | Geçiş listesini yeniden okur |
| `gym.devices` | `gym` | Agent ya da kapı ilk kez göründüğünde; sürüm, erişilebilirlik veya hata değiştiğinde | Kapı ve agent listesini yeniden okur |
| `gym.agent:{agentId}` | Yalnızca o turnike agent'ı (`POST /gym/access/agents/live-ticket`); personel bilet alamaz | Üye senkronu kuyruğa girdiğinde veya kapı ayarı değiştiğinde (`kind: work`), agent iptal edildiğinde ya da kapısı başka agent'a geçtiğinde (`kind: revoked`) | Agent `GET /work?fresh=1` ile işi hemen alır |
| `vet.pages` | `vet` | Çağrı gönderildiğinde (`kind: sent`, `recipientIds`) veya onaylandığında (`kind: ack`, `fromUserId`) | Alıcı gelen kutusunu, gönderen "gönderilenler"i yeniden okur |
| `diet.messages` | `diet` personeli | Herhangi bir danışan sohbetine mesaj yazıldığında (`clientId`, `author`) | Diyetisyen gelen kutusunu yeniden okur |
| `diet.messages:{clientId}` | O danışan (portal) veya `diet` personeli | Bu sohbete mesaj yazıldığında | Açık sohbeti yeniden okur |
| `parking.ops` | `parking` | Agent olayı işlendiğinde, komut onaylandığında, elle müdahale kuyruğa girdiğinde ya da agent durumu değiştiğinde | Operasyon ekranını yeniden okur |

## Yedek yoklama

Soket açıkken sabit aralıklı yoklama kapanmaz, seyrekleşir (örneğin OdivonGYM turnike ekranında 10 sn'den 60 sn'ye iner). Bir cihazın **çevrimdışı olması** sinyal üretmez, çünkü durum ancak heartbeat gelmeyince anlaşılır. Bu yüzden durum ekranları 60 sn'lik okumayı sürdürür.

## Uygulama durumu

- **OdivonGYM:** `src/app/core/live/live-channel.service.ts` ve turnike/erişim ekranı bağlandı.
- **OdivonPark, OdivonVet, OdivonDiet (web ve mobil):** sözleşme hazır, istemci tarafı henüz bağlanmadı. Bağlanana kadar mevcut yoklamaları aynen çalışır.

## Heartbeat'ler

Turnike ve otopark agent heartbeat'leri hub'ın belleğine yazılır. Hub, maddi bir değişiklikte, uykudan uyandıktan sonraki ilk heartbeat'te ve uyanık kaldıkça 75 saniyede bir kendi depolamasına yazar (uyuyan nesnenin belleği silinir; 10 dakikada bir yazıldığında çevrimiçi agent panelde çevrimdışı görünüyordu); heartbeat başına Firestore okuması ya da yazması yoktur. Hub'a ulaşılamazsa heartbeat eskisi gibi Firestore'a yazılır. Liste uçları (`/gym/access/gates`, `/gym/access/agents`, otopark agent listesi ve pano) Firestore kaydının üzerine hub'daki canlı durumu bindirir.

Turnike agent'ı (2.6+) canlı kanala bağlıyken 30 sn'de bir iş sormaz: `work` sinyaliyle sorar, 15 dakikada bir yedek sorgu ve 10 dakikada bir heartbeat gönderir. Açık soketin son `ping` zamanı heartbeat yerine geçer, bu yüzden 150 sn'lik çevrimiçi kuralı değişmez. Soket kapanınca hub `offlineSince` yazar ve `gym.devices` sinyali gönderir; panel agent'ı hemen çevrimdışı gösterir. Elektrik kesintisi gibi soketin kapanmadığı durumda çevrimdışı görünmesi ping'in 150 sn eskimesine kalır.
