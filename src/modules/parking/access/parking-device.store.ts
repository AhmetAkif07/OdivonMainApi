import { Firestore } from 'firebase-admin/firestore';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { OpsDatabase, opsDatabase } from '../../../shared/ops-db/ops-db';
import { moveOnce, tenantMarker } from '../../../shared/ops-db/tenant-markers';

export type ParkingRecord = Record<string, unknown> & { id: string };

const COMMANDS_MOVED = 'parking_device_commands_moved';
const EVENTS_SINCE = 'parking_device_events_since';
const WORK_LIMIT = 100;

/**
 * Parking agent queues in D1 (migrations/ops/0003). The agent polls `work` every 2 s while idle:
 * in Firestore that was a query read per poll (~43,000 reads a day per agent), in D1 it is free.
 * Event intake becomes INSERT OR IGNORE plus a processed flag instead of a read and two writes.
 *
 * Commands still waiting in Firestore are copied over once per tenant; events received before the
 * move are looked up in Firestore only when an agent re-sends one from before that time.
 * Without D1 every method returns null and the caller uses Firestore as before.
 */
export class ParkingDeviceStore {
  constructor(private readonly firebase: { readonly db: Firestore }) {}

  private legacy(tenantId: string, name: string) {
    return this.firebase.db.collection(tenantCollectionPath(tenantId, name));
  }

  private async commandsReady(tenantId: string): Promise<OpsDatabase | null> {
    const ops = opsDatabase();
    if (!ops) return null;
    await moveOnce(ops, tenantId, COMMANDS_MOVED, async () => {
      const open = await this.legacy(tenantId, TENANT_COLLECTION.parkingDeviceCommands).where('status', 'in', ['pending', 'delivered']).get();
      if (open.empty) return;
      await ops.batch(open.docs.map((doc) => insertCommand(ops, tenantId, { ...doc.data(), id: doc.id }, true)));
    });
    return ops;
  }

  /** Stores a new command; false without D1. */
  async createCommand(tenantId: string, command: ParkingRecord): Promise<boolean> {
    const ops = await this.commandsReady(tenantId);
    if (!ops) return false;
    await insertCommand(ops, tenantId, command, false).run();
    return true;
  }

  /** Hands the agent's pending commands (its lanes, or no lane) to it; null without D1. */
  async deliver(tenantId: string, agentId: string, laneIds: string[], nowIso: string): Promise<ParkingRecord[] | null> {
    const ops = await this.commandsReady(tenantId);
    if (!ops) return null;
    const lanes = laneIds.length ? ` OR lane_id IN (${laneIds.map(() => '?').join(', ')})` : '';
    const rows = await ops
      .prepare(
        `UPDATE parking_device_commands SET status = 'delivered',
           doc_json = json_set(doc_json, '$.status', 'delivered', '$.deliveredTo', ?, '$.deliveredAt', ?)
         WHERE tenant_id = ? AND id IN (
           SELECT id FROM parking_device_commands
           WHERE tenant_id = ? AND status = 'pending' AND (lane_id IS NULL${lanes})
           ORDER BY created_at, id LIMIT ?)
         RETURNING doc_json`,
      )
      .bind(agentId, nowIso, tenantId, tenantId, ...laneIds, WORK_LIMIT)
      .all<{ doc_json: string }>();
    // The agent gets the command as it was before delivery, like the Firestore version returned it.
    return rows.results
      .map((row) => {
        const { deliveredTo: _to, deliveredAt: _at, ...command } = JSON.parse(row.doc_json) as ParkingRecord;
        return { ...command, status: 'pending' } as ParkingRecord;
      })
      .sort((a, b) => String(a['createdAt'] ?? '').localeCompare(String(b['createdAt'] ?? '')));
  }

  async getCommand(tenantId: string, id: string): Promise<ParkingRecord | null | undefined> {
    const ops = await this.commandsReady(tenantId);
    if (!ops) return undefined;
    const row = await ops
      .prepare('SELECT doc_json FROM parking_device_commands WHERE tenant_id = ? AND id = ?')
      .bind(tenantId, id)
      .first<{ doc_json: string }>();
    return row ? (JSON.parse(row.doc_json) as ParkingRecord) : null;
  }

  async patchCommand(tenantId: string, command: ParkingRecord, patch: Record<string, unknown>): Promise<void> {
    const ops = opsDatabase();
    if (!ops) return;
    const next = { ...command, ...patch };
    await ops
      .prepare('UPDATE parking_device_commands SET status = ?, doc_json = ? WHERE tenant_id = ? AND id = ?')
      .bind(String(next['status']), JSON.stringify(next), tenantId, command.id)
      .run();
  }

  /**
   * Records an event unless it is known; returns whether it was processed already, or null
   * without D1. `deviceTime` before the move: the event may have been received into Firestore.
   */
  async receiveEvent(tenantId: string, event: ParkingRecord, nowIso: string): Promise<{ processed: boolean } | null> {
    const ops = opsDatabase();
    if (!ops) return null;
    const since = await tenantMarker(ops, tenantId, EVENTS_SINCE, nowIso);
    if (String(event['deviceTime'] ?? '') < since) {
      const old = await this.legacy(tenantId, TENANT_COLLECTION.parkingDeviceEvents).doc(event.id).get();
      if (old.exists && old.data()?.['processed']) return { processed: true };
    }
    await ops
      .prepare('INSERT OR IGNORE INTO parking_device_events (tenant_id, id, processed, received_at, doc_json) VALUES (?, ?, 0, ?, ?)')
      .bind(tenantId, event.id, nowIso, JSON.stringify(event))
      .run();
    const row = await ops
      .prepare('SELECT processed FROM parking_device_events WHERE tenant_id = ? AND id = ?')
      .bind(tenantId, event.id)
      .first<{ processed: number }>();
    return { processed: Number(row?.processed) === 1 };
  }

  async finishEvent(tenantId: string, id: string, patch: { processed: boolean } & Record<string, unknown>): Promise<void> {
    const ops = opsDatabase();
    if (!ops) return;
    const row = await ops
      .prepare('SELECT doc_json FROM parking_device_events WHERE tenant_id = ? AND id = ?')
      .bind(tenantId, id)
      .first<{ doc_json: string }>();
    const doc = { ...(row ? (JSON.parse(row.doc_json) as Record<string, unknown>) : {}), ...patch };
    await ops
      .prepare('UPDATE parking_device_events SET processed = ?, doc_json = ? WHERE tenant_id = ? AND id = ?')
      .bind(patch.processed ? 1 : 0, JSON.stringify(doc), tenantId, id)
      .run();
  }
}

function insertCommand(ops: OpsDatabase, tenantId: string, command: ParkingRecord, ignore: boolean) {
  return ops
    .prepare(
      `INSERT ${ignore ? 'OR IGNORE ' : ''}INTO parking_device_commands (tenant_id, id, lane_id, status, created_at, doc_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      tenantId,
      command.id,
      typeof command['laneId'] === 'string' && command['laneId'] ? command['laneId'] : null,
      String(command['status'] ?? 'pending'),
      String(command['createdAt'] ?? new Date().toISOString()),
      JSON.stringify(command),
    );
}
