import { ApiProperty } from '@nestjs/swagger';
import { IsISO8601 } from 'class-validator';
import type { CollectionReference } from 'firebase-admin/firestore';

/**
 * "What changed since?" for the panel's shared lists (members, products, sales, accounting).
 *
 * The panel loads a list once per tab and then asks only for the documents whose `updatedAt` is
 * at or after its cursor: about one read when nothing changed, instead of reading the whole list
 * on every screen. Every write stamps `updatedAt` (createBaseFields / touchBaseFields), a soft
 * delete included, so deleted rows come back too (with `deletedAt`) and the panel drops them.
 * `updatedAt >=` is served by Firestore's automatic single-field index.
 */

/** Writes are stamped before they commit, so each request reads a little before the cursor. */
export const CHANGES_OVERLAP_MS = 2 * 60_000;
/** More changes than this: the answer says incomplete and the panel reloads the whole list. */
export const MAX_CHANGES = 500;

export interface ChangesResult<T> {
  items: T[];
  complete: boolean;
  cursor: string;
}

/** `GET …/changes?since=`: the cursor of the previous answer. */
export class ChangesQueryDto {
  @ApiProperty({ description: 'The cursor of the previous answer (an ISO time from the server).' })
  @IsISO8601()
  since!: string;
}

/**
 * A deleted record only tells the panel to drop it: its id, uid and times, none of its data (a
 * soft-deleted member's personal data must not keep travelling).
 */
export function tombstone<T extends { id?: string; updatedAt?: string; deletedAt?: string | null }>(item: T): T {
  if (!item.deletedAt) return item;
  const { id, updatedAt, deletedAt } = item;
  const uid = (item as { uid?: string }).uid;
  return { id, ...(uid ? { uid } : {}), updatedAt, deletedAt } as T;
}

export async function changedSince<T extends { id?: string; updatedAt?: string; deletedAt?: string | null }>(
  collection: CollectionReference,
  since: string,
): Promise<ChangesResult<T>> {
  const from = new Date(Date.parse(since) - CHANGES_OVERLAP_MS).toISOString();
  const snapshot = await collection.where('updatedAt', '>=', from).limit(MAX_CHANGES + 1).get();
  const items = snapshot.docs.slice(0, MAX_CHANGES).map((doc) => {
    const item = doc.data() as T;
    return tombstone({ ...item, id: item.id ?? doc.id });
  });
  const cursor = items.reduce((latest, item) => (String(item.updatedAt ?? '') > latest ? String(item.updatedAt) : latest), since);
  return { items, complete: snapshot.docs.length <= MAX_CHANGES, cursor };
}

/** `GET …/range?from=&to=`: an ISO instant range, `to` exclusive (the panel's local day bounds). */
export class RangeQueryDto {
  @ApiProperty({ description: 'Start (ISO time, inclusive).' })
  @IsISO8601()
  from!: string;

  @ApiProperty({ description: 'End (ISO time, exclusive).' })
  @IsISO8601()
  to!: string;
}
