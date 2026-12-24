# Şifre bağlantıları

Ortak Firebase projesini kullanan ürünlerin davet ve "Şifremi unuttum" bağlantıları. Firebase'in kendi maili ve
`firebaseapp.com/__/auth/action` sayfası kullanılmaz; mail info@odivon.com'dan, ürünün adıyla gider.
Kod: `src/shared/password-links/`. Satış ortağı paneli aynı kurguyu kendi uçlarıyla kullanır (`docs/partnerlik-modulu.md`).

| Uç (oturumsuz, `/api/v1`) | Sınır (IP başına) | Açıklama |
| --- | --- | --- |
| `POST /identity/password/request` | 15 dk'da 5 | `{ email, product }`. Yanıt her adres için aynı: `{ received: true }` |
| `POST /identity/password/check` | dakikada 30 | `{ token }` → `{ valid, purpose, name, email, product }` |
| `POST /identity/password/complete` | 15 dk'da 10 | `{ token, password }` → `{ email, product, loginUrl }`; geçersiz bağlantı 410 `PASSWORD_LINK_INVALID` |
| `GET /identity/password?kod=…` | dakikada 30 | Ortak şifre sayfası (HTML form); açmak bağlantıyı harcamaz |

- Süre: davet 7 gün; sıfırlama, kullanılmış hesaba yeniden davet ve yönetim panelinin ürettiği bağlantı 1 saat.
- Bir kez kullanılır; şifre belirlenince hesabın açık bağlantılarının hepsi silinir. Hesabın e-postası değişirse veya
  hesap devre dışı kalırsa bağlantı çalışmaz.
- Hesap başına dakikada 1 sıfırlama maili, en çok 5 açık sıfırlama bağlantısı.
- `accountPasswordLinks` koleksiyonunda token'ın yalnız SHA-256 özeti durur.
- `product`, isteğin yapıldığı üründür. Hesap o ürünü kullanmıyorsa profilindeki ilk ürünün bağlantısı gider.

## Yeni ürünün kendi sayfası

1. Web uygulamasına `/sifre-belirle?kod=…` sayfası eklenir ve yayınlanır.
2. Ürün `wrangler.jsonc` içindeki `PASSWORD_PAGE_PRODUCTS` listesine eklenir ve MainApi yayınlanır.

Listede olmayan ürünlerin bağlantısı ortak sayfayı açar. Web adresleri `password-apps.ts` içindedir,
`APP_URL_<ÜRÜN>` ile değiştirilebilir.
