import { MediaBucket, setMediaBucket } from '../../shared/media/media-store';
import { TenantContext, TenantStore } from '../../shared/tenancy/tenant.context';
import { DietMediaController } from './diet-media.controller';
import { DietMediaService, verifyMediaLink } from './diet-media.service';

class MemoryBucket implements MediaBucket {
  readonly objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  async put(key: string, value: ArrayBuffer | Uint8Array, options?: { httpMetadata?: { contentType?: string } }) {
    this.objects.set(key, { bytes: new Uint8Array(value), contentType: options?.httpMetadata?.contentType });
  }
  async get(key: string) {
    const object = this.objects.get(key);
    if (!object) return null;
    const copy = object.bytes.slice();
    return { arrayBuffer: async () => copy.buffer, httpMetadata: { contentType: object.contentType } };
  }
  async delete(key: string | string[]) {
    for (const item of Array.isArray(key) ? key : [key]) this.objects.delete(item);
  }
}

const store = (tenantId: string): TenantStore => ({ tenantId, userId: 'u', role: 'owner', modules: ['diet'], email: '', displayName: '' });
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

function fakeResponse() {
  const res = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    set(h: Record<string, string> | string, v?: string) {
      if (typeof h === 'string') res.headers[h] = v!;
      else Object.assign(res.headers, h);
      return res;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    type() {
      return res;
    },
    send(body: unknown) {
      res.body = body;
      return res;
    },
  };
  return res;
}

describe('DietMediaService', () => {
  afterEach(() => setMediaBucket(null));

  it('keeps data URLs in Firestore when R2 is not configured', async () => {
    const tenant = new TenantContext();
    const media = new DietMediaService(tenant);
    await tenant.run(store('clinic-a'), async () => {
      expect(await media.store('meal-logs', PNG)).toBe(PNG);
      expect(media.url(PNG)).toBe(PNG);
    });
  });

  it('moves images to R2, serves them through signed links and accepts its own links back', async () => {
    const bucket = new MemoryBucket();
    setMediaBucket(bucket);
    const tenant = new TenantContext();
    const media = new DietMediaService(tenant);
    const stored = await tenant.run(store('clinic-a'), () => media.store('posts', PNG));
    expect(stored).toMatch(/^r2:tenants\/clinic-a\/diet\/posts\//);
    expect(bucket.objects.size).toBe(1);

    const link = media.url(stored)!;
    expect(link).toMatch(/^https:\/\/mainapi\.odivon\.com\/api\/v1\/diet\/media\?k=/);
    const url = new URL(link);
    const [k, e, s] = ['k', 'e', 's'].map((p) => url.searchParams.get(p) ?? undefined);
    expect(verifyMediaLink(k, e, s)).toBe(stored!.slice(3));
    expect(verifyMediaLink(k, e, `${s!.slice(0, -1)}x`)).toBeNull();
    expect(verifyMediaLink(k, '1000000000000', s)).toBeNull();

    const res = fakeResponse();
    await new DietMediaController().get(k, e, s, res as never);
    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toBe('image/png');
    expect(res.headers['Cross-Origin-Resource-Policy']).toBe('cross-origin');

    // Editing a post sends the link back unchanged: same object, no new upload.
    await expect(tenant.run(store('clinic-a'), () => media.store('posts', link))).resolves.toBe(stored);
    // Another clinic cannot claim it.
    await expect(tenant.run(store('clinic-b'), () => media.store('posts', link))).rejects.toMatchObject({ code: 'DIET_RECORD_INVALID' });
    expect(bucket.objects.size).toBe(1);
  });
});
