import { MachineCeRepository } from '../../modules/machine-ce/machine-ce.repository';
import { TenantContext } from '../tenancy/tenant.context';
import { FakeFirestore } from '../testing/fake-firestore';
import { MediaBucket, parseDataUrl, setMediaBucket } from './media-store';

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

afterEach(() => setMediaBucket(null));

describe('media store', () => {
  it('parses base64 data URLs', () => {
    expect(parseDataUrl('data:application/pdf;base64,QUJD')).toEqual({ contentType: 'application/pdf', base64: 'QUJD' });
    expect(parseDataUrl('https://example.com/x.pdf')).toBeNull();
  });

  it('keeps machine CE attachment bytes in R2 and only the key in Firestore', async () => {
    const bucket = new MemoryBucket();
    setMediaBucket(bucket);
    const db = new FakeFirestore();
    const tenant = new TenantContext();
    const repo = new MachineCeRepository({ db } as never, tenant);
    const store = { tenantId: 't1', userId: 'u1', role: 'owner' as const, modules: [], email: 'o@x', branchIds: [], allBranches: true };
    await tenant.run(store as never, async () => {
      const record = await repo.create({ kind: 'machine', name: 'Pres', location: 'Atölye' } as never);
      const dataUrl = `data:application/pdf;base64,${Buffer.from('%PDF-1.7 test').toString('base64')}`;
      const updated = await repo.uploadAttachment(record.id, { name: 'Kılavuz', category: 'manual', mimeType: 'application/pdf', size: 13, dataUrl });
      const attachmentId = updated.attachments![0].id;

      const stored = [...db.docs.entries()].find(([path]) => path.endsWith(`/${attachmentId}`))![1];
      expect(stored).toMatchObject({ dataUrl: '', mediaKey: `tenants/t1/machine-ce/${attachmentId}` });
      expect(bucket.objects.get(`tenants/t1/machine-ce/${attachmentId}`)?.contentType).toBe('application/pdf');
      expect((await repo.getAttachment(record.id, attachmentId)).dataUrl).toBe(dataUrl);

      await repo.deleteAttachment(record.id, attachmentId);
      expect(bucket.objects.size).toBe(0);
    });
  });

  it('keeps the bytes in Firestore when no bucket is configured', async () => {
    const db = new FakeFirestore();
    const tenant = new TenantContext();
    const repo = new MachineCeRepository({ db } as never, tenant);
    const store = { tenantId: 't1', userId: 'u1', role: 'owner' as const, modules: [], email: 'o@x', branchIds: [], allBranches: true };
    await tenant.run(store as never, async () => {
      const record = await repo.create({ kind: 'machine', name: 'Pres', location: 'Atölye' } as never);
      const dataUrl = 'data:text/plain;base64,QUJD';
      const updated = await repo.uploadAttachment(record.id, { name: 'Not', category: 'other', mimeType: 'text/plain', size: 3, dataUrl });
      expect((await repo.getAttachment(record.id, updated.attachments![0].id)).dataUrl).toBe(dataUrl);
    });
  });
});
