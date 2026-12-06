import { setAiBackend } from '../../../shared/ai-data/ai-store';
import { FakeFirestore } from '../../../shared/testing/fake-firestore';
import { FakeMongoBackend } from '../../../shared/testing/fake-mongo-backend';

/**
 * Faz 3.2: the same sales suites with aiLeads behind the Mongo store (Mongo semantics in memory,
 * sharing the test's FakeFirestore documents so seeds and assertions read the same).
 */
let backend: FakeMongoBackend;
beforeEach(() => {
  backend = new FakeMongoBackend(() => FakeFirestore.latest!.docs);
  setAiBackend(backend);
});

describe('in Mongo mode', () => {
  // Loading the suites inside this describe registers their tests a second time, under Mongo mode.
  /* eslint-disable @typescript-eslint/no-require-imports */
  require('./sales.spec');
  require('./sales-automation.spec');
  /* eslint-enable @typescript-eslint/no-require-imports */

  it('really went through the Mongo backend', async () => {
    const { PlatformSalesService } = await import('./sales.service');
    const db = new FakeFirestore();
    db.docs.set('aiLeads/l1', { id: 'l1', name: 'Fit', pipeline: { status: 'new' }, lastSeenAt: '2026-12-01T00:00:00Z' });
    const service = new PlatformSalesService({ db } as never, { status: () => ({}) } as never, {} as never, {} as never);
    await service.overview({}).catch(() => undefined);
    expect(backend.finds).toBeGreaterThan(0);
  });
});
