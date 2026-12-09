import { resetAuthCaches } from './src/shared/auth/auth-cache';
import { resetLiveDocsState } from './src/shared/firestore/live-docs';
import { resetGymStoreFieldChecks } from './src/modules/gym/shared/gym-store';
import { resetMemberCountsCache } from './src/modules/gym/reports/member-counts';
import { setOpsDatabase } from './src/shared/ops-db/ops-db';
import { setMediaBucket } from './src/shared/media/media-store';
import { setLiveHub } from './src/shared/live/live-hub';
import { setAiBackend } from './src/shared/ai-data/ai-store';

// Guard and list caches are per isolate (module-level): tests must not see each other's data.
beforeEach(() => {
  resetAuthCaches();
  resetLiveDocsState();
  resetGymStoreFieldChecks();
  resetMemberCountsCache();
  setOpsDatabase(null);
  setMediaBucket(null);
  setLiveHub(null);
  setAiBackend(null);
});
