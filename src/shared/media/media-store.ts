/**
 * File bytes (uploaded documents, attachments) in Cloudflare R2 instead of base64 inside
 * Firestore documents (Faz 2.6): a 700 KB file stored as base64 is ~1 MB of document, read in full
 * every time the document is read, and close to Firestore's 1 MiB document limit.
 *
 * This is the subset of the R2 binding the services use. The Worker passes its `MEDIA` binding at
 * bootstrap; without one (R2 not set up yet, local Node) files stay in Firestore as before, and
 * readers handle both: a document carries either the bytes or a `mediaKey`.
 */
export interface MediaObject {
  arrayBuffer(): Promise<ArrayBuffer>;
  httpMetadata?: { contentType?: string };
}

export interface MediaBucket {
  put(key: string, value: ArrayBuffer | Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<MediaObject | null>;
  delete(key: string | string[]): Promise<void>;
}

let bucket: MediaBucket | null = null;

export function setMediaBucket(value: MediaBucket | null | undefined): void {
  bucket = value ?? null;
}

/** The media bucket, or null when none is configured (files stay in Firestore). */
export function mediaBucket(): MediaBucket | null {
  return bucket;
}

/** Object key of a tenant's file: tenants/{tenantId}/{area}/{id}. */
export function mediaKey(tenantId: string, area: string, id: string): string {
  return `tenants/${tenantId}/${area}/${id}`;
}

/** Stores base64 bytes in R2; returns the key, or null without a bucket. */
export async function putBase64(key: string, base64: string, contentType: string): Promise<string | null> {
  const target = mediaBucket();
  if (!target) return null;
  await target.put(key, Buffer.from(base64, 'base64'), { httpMetadata: { contentType } });
  return key;
}

/** The stored bytes as base64, or null if the object (or the bucket) is missing. */
export async function getBase64(key: string): Promise<string | null> {
  const object = await mediaBucket()?.get(key);
  return object ? Buffer.from(await object.arrayBuffer()).toString('base64') : null;
}

export async function deleteMedia(key: string | null | undefined): Promise<void> {
  if (key) await mediaBucket()?.delete(key);
}

/** Splits a data: URL into its content type and base64 payload (null if it is not one). */
export function parseDataUrl(dataUrl: string): { contentType: string; base64: string } | null {
  const match = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/s.exec(dataUrl);
  return match ? { contentType: match[1] || 'application/octet-stream', base64: match[2] } : null;
}
