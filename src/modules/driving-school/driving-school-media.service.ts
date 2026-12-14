import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { deleteMedia, getBase64, mediaBucket, mediaKey, putBase64 } from '../../shared/media/media-store';

export const ALLOWED_DOC_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const WINDOW_MS = 7 * 24 * 3600 * 1000;
const KEY_RE = /^tenants\/[A-Za-z0-9_-]{1,128}\/(driving-school-docs|driving-school\/docs)\/[A-Za-z0-9_-]{4,160}$/;

function secret(): string {
  return process.env.DRIVING_SCHOOL_MEDIA_SECRET || process.env.DIET_MEDIA_SECRET || process.env.FIREBASE_PRIVATE_KEY || 'odivon-driving-local-media';
}

function sign(key: string, exp: number): string {
  return createHmac('sha256', secret()).update(`driving-media:${key}:${exp}`).digest('base64url').slice(0, 32);
}

function apiOrigin(): string {
  return (process.env.PUBLIC_API_URL?.trim() || 'https://mainapi.odivon.com').replace(/\/+$/, '');
}

export function verifyDrivingMediaLink(
  key: string | undefined,
  exp: string | undefined,
  sig: string | undefined,
  now = Date.now(),
): string | null {
  if (!key || !exp || !sig || !KEY_RE.test(key) || !/^\d{10,16}$/.test(exp)) return null;
  if (Number(exp) < now) return null;
  const expected = Buffer.from(sign(key, Number(exp)));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given) ? key : null;
}

/**
 * Stores student MEB documents (PDF, JPG, PNG, WebP up to 10 MB) in Cloudflare R2 when bound,
 * and issues short-lived HMAC-signed URLs via `GET /api/v1/driving-school/media`.
 */
@Injectable()
export class DrivingSchoolMediaService {
  private readonly logger = new Logger(DrivingSchoolMediaService.name);

  hasR2(): boolean {
    return Boolean(mediaBucket());
  }

  async putStudentDoc(tenantId: string, docId: string, base64: string, mimeType: string): Promise<string | null> {
    if (!mediaBucket()) return null;
    const key = mediaKey(tenantId, 'driving-school/docs', docId);
    try {
      return await putBase64(key, base64, mimeType);
    } catch (error) {
      this.logger.warn(`R2 put failed for ${key}, falling back to Firestore: ${String(error)}`);
      return null;
    }
  }

  async getBase64(key: string): Promise<string | null> {
    return getBase64(key);
  }

  async delete(key: string | null | undefined): Promise<void> {
    await deleteMedia(key);
  }

  signedUrl(key: string | null | undefined, now = Date.now()): string | null {
    if (!key) return null;
    const exp = (Math.floor(now / WINDOW_MS) + 2) * WINDOW_MS;
    return `${apiOrigin()}/api/v1/driving-school/media?k=${encodeURIComponent(key)}&e=${exp}&s=${sign(key, exp)}`;
  }
}

@ApiExcludeController()
@Controller('driving-school/media')
export class DrivingSchoolMediaController {
  @Get()
  async get(
    @Query('k') k: string | undefined,
    @Query('e') e: string | undefined,
    @Query('s') s: string | undefined,
    @Res() res: Response,
  ) {
    const key = verifyDrivingMediaLink(k, e, s);
    const obj = key ? await mediaBucket()?.get(key).catch(() => null) : null;
    const contentType = obj?.httpMetadata?.contentType ?? '';
    if (!obj || !ALLOWED_DOC_MIMES.has(contentType)) {
      res.set('Cache-Control', 'no-store');
      return res.status(404).type('text/plain').send('Not found');
    }
    const bytes = Buffer.from(await obj.arrayBuffer());
    res.set({
      'Content-Type': contentType,
      'Cache-Control': 'private, max-age=86400',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    return res.status(200).send(bytes);
  }
}
