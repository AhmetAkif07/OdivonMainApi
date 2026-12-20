/**
 * Browser origins of the Odivon clients that call this API. Requests without an Origin header
 * (mobile apps, server-to-server, curl) are not affected by CORS and are always let through.
 * `CORS_ORIGIN` (comma separated) adds origins on top of these; there is no wildcard.
 */
export const DEFAULT_CORS_ORIGINS: readonly string[] = [
  'https://hair.odivon.com',
  'https://gym.odivon.com',
  'https://vet.odivon.com',
  'https://spa.odivon.com',
  'https://rent.odivon.com',
  'https://beauty.odivon.com',
  'https://odivonpro-beauty.pages.dev',
  'https://odivonprobeauty.pages.dev',
  'https://odivonprobeauty.dogangns-98.workers.dev',
  'https://admin.odivon.com',
  'https://odivon-main-api-a2095.web.app',
  'https://odivon-main-api-a2095.firebaseapp.com',
  'https://farm.odivon.com',
  'https://odivonfarm.web.app',
  'https://odivonprohair.dogangns-98.workers.dev',
  'https://odivon-gym-client.dogangns-98.workers.dev',
  'https://odivon-panel.dogangns-98.workers.dev',
  'https://odivonapm.dogangns-98.workers.dev',
  'https://apm.odivon.com',
  'https://odivonvetclient.dogangns-98.workers.dev',
  'https://odivon-management.dogangns-98.workers.dev',
  'https://odivon-rentacar.dogangns-98.workers.dev',
  'https://machinece.odivon.com',
  'https://odivon-machine-ce.pages.dev',
  'https://firesafe.odivon.com',
  'https://foodlabel.odivon.com',
  'https://productsafe.odivon.com',
  'https://fgas.odivon.com',
  'https://park.odivon.com',
  'https://diet.odivon.com',
  'https://kids.odivon.com',
  'https://driving.odivon.com',
  'https://payfair.odivon.com',
  'https://cargodocs.odivon.com',
  // odivon.com: partnerlik başvuru formu ve canlı fiyatlar; partner.odivon.com: partner paneli.
  'https://odivon.com',
  'https://www.odivon.com',
  'https://partner.odivon.com',
];

/** Local dev servers (`ng serve` on :4200 and friends) on any port. */
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

export function allowedCorsOrigins(configured: string | undefined): Set<string> {
  const extra = (configured ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin && origin !== '*');
  return new Set([...DEFAULT_CORS_ORIGINS, ...extra]);
}

export function isCorsOriginAllowed(
  origin: string | undefined,
  allowed: Set<string>,
  allowLocal = process.env.NODE_ENV !== 'production',
): boolean {
  if (!origin) return true;
  return (allowLocal && LOCAL_ORIGIN.test(origin)) || allowed.has(origin);
}

/**
 * Unauthenticated endpoints that clinic websites call from their own domains (e.g. a diet
 * clinic's www.klinik.com), and the landing-page live chat widget (support/chat/public). Any origin may read them, without credentials.
 */
const PUBLIC_PATH = /^\/api\/v1\/(diet\/public|support\/chat\/public)\//;

export interface CorsDecision {
  origin: boolean;
  credentials: boolean;
  maxAge: number;
}

export function corsFor(path: string | undefined, origin: string | undefined, allowed: Set<string>): CorsDecision {
  if (PUBLIC_PATH.test(path ?? '')) return { origin: true, credentials: false, maxAge: 7200 };
  return { origin: isCorsOriginAllowed(origin, allowed), credentials: true, maxAge: 7200 };
}
