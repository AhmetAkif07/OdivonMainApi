import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { mediaBucket, mediaKey, parseDataUrl, putBase64 } from '../../shared/media/media-store';
import { TenantContext } from '../../shared/tenancy/tenant.context';

/** Stored image fields hold `r2:<object key>` once the bytes are in R2 (else the old data URL). */
const R2 = 'r2:';
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
/** Links stay the same within a window so browsers can cache the image; valid 7–14 days. */
const WINDOW_MS = 7 * 24 * 3600 * 1000;
const KEY = /^tenants\/[A-Za-z0-9_-]{1,128}\/diet\/(meal-logs|posts|consents)\/[A-Za-z0-9-]{8,64}$/;

export type DietMediaArea = 'meal-logs' | 'posts' | 'consents';

function secret(): string {
  return process.env.DIET_MEDIA_SECRET || process.env.FIREBASE_PRIVATE_KEY || 'odivon-diet-local-media';
}

function sign(key: string, exp: number): string {
  return createHmac('sha256', secret()).update(`diet-media:${key}:${exp}`).digest('base64url').slice(0, 32);
}

function apiOrigin(): string {
  return (process.env.PUBLIC_API_URL?.trim() || 'https://mainapi.odivon.com').replace(/\/+$/, '');
}

/** The object key behind a valid, unexpired media link (null otherwise). */
export function verifyMediaLink(key: string | undefined, exp: string | undefined, sig: string | undefined, now = Date.now()): string | null {
  if (!key || !exp || !sig || !KEY.test(key) || !/^\d{10,16}$/.test(exp)) return null;
  if (Number(exp) < now) return null;
  const expected = Buffer.from(sign(key, Number(exp)));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given) ? key : null;
}

/**
 * Diet photos (meal diary, site posts, consent signatures) in Cloudflare R2. Writes accept a data
 * URL (new image) or a link this service handed out (unchanged image); reads turn `r2:` values
 * into signed `GET /diet/media` links. Without the R2 binding nothing changes: data URLs stay
 * in Firestore, and old data-URL records keep working after R2 is on.
 */
@Injectable()
export class DietMediaService {
  private readonly logger = new Logger(DietMediaService.name);

  constructor(private readonly tenant: TenantContext) {}

  /** Value to store for an incoming image field. */
  async store(area: DietMediaArea, value: string | null | undefined): Promise<string | null> {
    if (!value) return null;
    if (/^https?:\/\//.test(value)) return this.fromLink(value);
    const parsed = parseDataUrl(value);
    if (!parsed || !IMAGE_TYPES.has(parsed.contentType) || !mediaBucket()) return value;
    const key = mediaKey(this.tenant.getTenantId(), `diet/${area}`, randomUUID());
    try {
      const stored = await putBase64(key, parsed.base64, parsed.contentType);
      return stored ? `${R2}${stored}` : value;
    } catch (error) {
      this.logger.warn(`R2 put failed, keeping the image in Firestore: ${String(error)}`);
      return value;
    }
  }

  /** What clients get for a stored image field: a signed link for R2 objects, else as stored. */
  url(value: string | null | undefined, now = Date.now()): string | null {
    if (!value) return null;
    if (!value.startsWith(R2)) return value;
    const key = value.slice(R2.length);
    const exp = (Math.floor(now / WINDOW_MS) + 2) * WINDOW_MS;
    return `${apiOrigin()}/api/v1/diet/media?k=${encodeURIComponent(key)}&e=${exp}&s=${sign(key, exp)}`;
  }

  /** A link we issued, sent back unchanged (e.g. editing a post): back to `r2:<key>` of this tenant. */
  private fromLink(link: string): string {
    let key: string | null = null;
    try {
      const url = new URL(link);
      if (url.pathname.endsWith('/api/v1/diet/media')) {
        key = verifyMediaLink(url.searchParams.get('k') ?? undefined, url.searchParams.get('e') ?? undefined, url.searchParams.get('s') ?? undefined, 0);
      }
    } catch {
      key = null;
    }
    if (!key || !key.startsWith(`tenants/${this.tenant.getTenantId()}/`)) {
      throw new AppException(ErrorCode.DIET_RECORD_INVALID, 'Görsel bağlantısı geçersiz, görseli yeniden yükleyin.');
    }
    return `${R2}${key}`;
  }
}

/** Reads an R2 image for the media endpoint (null if missing or not an image). */
export async function readDietMedia(key: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  const object = await mediaBucket()?.get(key);
  if (!object) return null;
  const contentType = object.httpMetadata?.contentType ?? '';
  if (!IMAGE_TYPES.has(contentType)) return null;
  return { bytes: Buffer.from(await object.arrayBuffer()), contentType };
}
