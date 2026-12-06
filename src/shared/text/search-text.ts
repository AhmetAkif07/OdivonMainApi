/**
 * Ortak arama kuralı (OdivonGYM panelindeki core/search/search-text.ts ile aynı; ikisi birlikte değişmeli).
 *
 * - Büyük/küçük harf ve Türkçe karakter duyarsız: "ismail" → "İsmail", "sukru" → "Şükrü",
 *   "isil" → "Işıl" (`toLowerCase()` "İ"yi "i̇" yaptığı için eskiden bulunmuyordu).
 * - Birden çok kelime: hepsi geçmeli, sıra önemsiz ("yilmaz ahmet" → "Ahmet Can Yılmaz").
 * - Telefon: yalnızca rakamlar karşılaştırılır; "0555 111 22 33", "5551112233", "+90 555…"
 *   biçimleri birbirini bulur.
 */

/** Küçük harf, Türkçe karakterler sade (ı/İ→i, ş→s, ğ→g, ü→u, ö→o, ç→c), baştaki/sondaki boşluk yok. */
export function foldText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim();
}

function digitsOf(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).replace(/\D/g, '');
}

/** Aranan numaradan ülke kodu (90) ve baştaki 0 atılır; kayıttaki biçim ne olursa olsun içinde bulunur. */
function phoneQuery(digits: string): string {
  const national = digits.length >= 12 && digits.startsWith('90') ? digits.slice(2) : digits;
  return national.replace(/^0+/, '');
}

const PHONE_LIKE = /^[\d\s+\-().]+$/;

/**
 * `values` alanlarından biri (ya da birkaçı birlikte) aramayla eşleşiyor mu. Boş arama her kaydı bulur.
 * Rakam ve telefon işaretlerinden oluşan arama, alanların rakamlarıyla da karşılaştırılır.
 */
export function matchesSearch(query: string | null | undefined, ...values: unknown[]): boolean {
  const raw = (query ?? '').trim();
  if (!raw) return true;
  const present = values.filter((value) => value !== null && value !== undefined && value !== '');
  const text = foldText(present.join(' '));
  if (PHONE_LIKE.test(raw)) {
    const wanted = phoneQuery(digitsOf(raw));
    if (wanted.length >= 3 && present.some((value) => digitsOf(value).includes(wanted))) return true;
  }
  return foldText(raw)
    .split(/\s+/)
    .filter(Boolean)
    .every((token) => text.includes(token));
}

