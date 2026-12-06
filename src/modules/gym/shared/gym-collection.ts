import { CollectionReference } from 'firebase-admin/firestore';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { isDeleted } from '../../../shared/firestore/base-document';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { liveSnapshot } from '../../../shared/firestore/live-docs';

export function gymCollection(
  firebase: FirebaseService,
  tenantContext: TenantContext,
  name: string,
) {
  return firebase.db.collection(tenantCollectionPath(tenantContext.getTenantId(), name));
}

export async function listUndeleted<T extends { deletedAt?: string | null; createdAt?: string; id?: string }>(
  collection: CollectionReference,
): Promise<T[]> {
  const snapshot = await liveSnapshot(collection);
  return snapshot.docs
    .map((doc) => doc.data() as T)
    .filter((item) => !isDeleted(item))
    .sort(
      (left, right) =>
        String(right.createdAt ?? '').localeCompare(String(left.createdAt ?? '')) || String(right.id ?? '').localeCompare(String(left.id ?? '')),
    );
}
