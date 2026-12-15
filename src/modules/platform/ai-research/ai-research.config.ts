import { PRODUCT_MODULES } from '../../../shared/authorization/constants';

/**
 * Odivon AI pazar araştırması: şehir/ilçe listesi ve sabitler.
 * OdivonAI/src/config.ts ile aynı tutulmalı (runner aynı şehir anahtarlarını bekler).
 */
export const AI_RESEARCH_CITIES: Record<string, { name: string; districts: string[] }> = {
  antalya: {
    name: 'Antalya',
    districts: [
      'Muratpaşa', 'Konyaaltı', 'Kepez', 'Döşemealtı', 'Aksu',
      'Alanya', 'Manavgat', 'Serik', 'Kemer', 'Kumluca',
      'Finike', 'Kaş', 'Demre', 'Elmalı', 'Korkuteli',
      'Gazipaşa', 'Akseki', 'Gündoğmuş', 'İbradı',
    ],
  },
};

/**
 * Araştırılabilir sektörler; anahtarlar Odivon ürün modülleriyle (PRODUCT_MODULES) aynıdır.
 * OdivonAI/src/sectors.ts ile aynı tutulmalı (kategori filtresi, sınıflandırma ve mesaj kuralları orada).
 */
export const AI_RESEARCH_SECTORS = {
  gym: {
    label: 'Spor Salonu (Odivon Gym)',
    defaultKeywords: ['spor salonu', 'fitness', 'gym', 'pilates stüdyosu', 'crossfit'],
  },
  vet: {
    label: 'Veteriner (Odivon Vet)',
    defaultKeywords: ['veteriner', 'veteriner kliniği', 'hayvan hastanesi', 'veteriner polikliniği'],
  },
  hair: {
    label: 'Kuaför / Berber (Odivon ProHair)',
    defaultKeywords: ['kuaför', 'berber', 'erkek kuaförü', 'kadın kuaförü', 'saç tasarım'],
  },
  beauty: {
    label: 'Güzellik Merkezi (Odivon ProBeauty)',
    defaultKeywords: ['güzellik merkezi', 'güzellik salonu', 'cilt bakımı', 'lazer epilasyon', 'estetik merkezi'],
  },
  spa: {
    label: 'Spa & Masaj (Odivon SPA)',
    defaultKeywords: ['spa', 'masaj salonu', 'hamam', 'wellness merkezi', 'termal spa'],
  },
  rentacar: {
    label: 'Rent A Car (Odivon RentACar)',
    defaultKeywords: ['rent a car', 'araç kiralama', 'oto kiralama'],
  },
  drivingschool: {
    label: 'Sürücü Kursu (Odivon DrivingSchool)',
    defaultKeywords: ['sürücü kursu', 'ehliyet kursu', 'direksiyon dersi'],
  },
  diet: {
    label: 'Diyetisyen / Beslenme (Odivon Diet)',
    defaultKeywords: ['diyetisyen', 'beslenme uzmanı', 'beslenme kliniği', 'diyet kliniği'],
  },
  parking: {
    label: 'Otopark (Odivon Park)',
    defaultKeywords: ['otopark', 'kapalı otopark', 'vale otopark'],
  },
  apm: {
    label: 'Randevulu İşletme (Odivon APM)',
    defaultKeywords: ['diş kliniği', 'psikolog', 'fizyoterapi merkezi', 'danışmanlık merkezi'],
  },
  farm: {
    label: 'Çiftlik / Tarım (Odivon Farm)',
    defaultKeywords: ['süt çiftliği', 'hayvancılık çiftliği', 'besi çiftliği', 'tarım işletmesi'],
  },
} as const;
export type AiResearchSector = keyof typeof AI_RESEARCH_SECTORS;
export const AI_RESEARCH_SECTOR_KEYS = Object.keys(AI_RESEARCH_SECTORS) as AiResearchSector[];

/** Sektör desteğinden önceki istemciler için (salon). */
export const AI_RESEARCH_DEFAULT_KEYWORDS = AI_RESEARCH_SECTORS.gym.defaultKeywords;

export const AI_RESEARCH_SOURCES = ['gmaps', 'osm'] as const;
export const AI_LEAD_PRIORITIES = ['sicak', 'ilik', 'soguk'] as const;

export const AI_RUN_STATUSES = ['queued', 'running', 'done', 'failed', 'cancelled'] as const;
export type AiRunStatus = (typeof AI_RUN_STATUSES)[number];

/** Satış hunisi: runner hiç dokunmaz, sadece panelden değişir. */
export const AI_LEAD_PIPELINE_STATUSES = [
  'new', 'contacted', 'replied', 'demo', 'won', 'lost', 'ignored',
] as const;
export type AiLeadPipelineStatus = (typeof AI_LEAD_PIPELINE_STATUSES)[number];

/** Lead'in hangi Odivon ürünü için hedeflendiği (ürün kategorisi). Panelden atanır; runner dokunmaz. */
export const AI_LEAD_PRODUCTS = PRODUCT_MODULES;
/** Ürün filtresinde "ürün atanmamış" anlamına gelen değer. */
export const AI_LEAD_PRODUCT_UNKNOWN = 'unknown';

/** Runner'ın kalp atışı bu belgeye yazılır (platformSettings koleksiyonu). */
export const AI_RUNNER_SETTINGS_DOC = 'aiResearchRunner';
/** Panelin yazdığı duraklat/devam komutu; runner dinler (OdivonAI/src/firestore.ts ile aynı ad). */
export const AI_RUNNER_CONTROL_DOC = 'aiResearchRunnerControl';
/** Runner'ın yazdığı son log satırları. */
export const AI_RUNNER_LOG_DOC = 'aiResearchRunnerLog';
/** Bu süreden eski kalp atışı = runner çevrimdışı. */
export const AI_RUNNER_OFFLINE_AFTER_MS = 90_000;
