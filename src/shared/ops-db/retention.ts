import { opsDatabase } from './ops-db';

const DAY_MS = 86_400_000;

/** How long D1 keeps operational rows (tenant_records carry their own expires_at). */
export const OPS_RETENTION_DAYS = {
  /** Turnstile events: reports and member histories look back at most a year. */
  accessLogs: 365,
  /** Parking agent intake rows: only needed for de-duplicating re-sent events. */
  parkingEvents: 30,
  /** Finished parking commands (applied / error). */
  parkingCommands: 30,
} as const;

export interface OpsRetentionResult {
  records: number;
  accessLogs: number;
  parkingEvents: number;
  parkingCommands: number;
}

/**
 * Daily retention in D1 (Faz 2.5): expired notifications, pager calls and booking codes
 * (tenant_records.expires_at), year-old turnstile events and old parking agent rows. One DELETE
 * per table; error logs keep their own purge (ErrorLogService.purgeOlderThan). Null without D1.
 */
export async function runOpsRetention(now = new Date()): Promise<OpsRetentionResult | null> {
  const ops = opsDatabase();
  if (!ops) return null;
  const nowIso = now.toISOString();
  const before = (days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();
  const [records, accessLogs, parkingEvents, parkingCommands] = (await ops.batch([
    ops.prepare('DELETE FROM tenant_records WHERE expires_at IS NOT NULL AND expires_at < ?').bind(nowIso),
    ops.prepare('DELETE FROM access_logs WHERE created_at < ?').bind(before(OPS_RETENTION_DAYS.accessLogs)),
    ops.prepare('DELETE FROM parking_device_events WHERE received_at < ?').bind(before(OPS_RETENTION_DAYS.parkingEvents)),
    ops
      .prepare("DELETE FROM parking_device_commands WHERE status NOT IN ('pending', 'delivered') AND created_at < ?")
      .bind(before(OPS_RETENTION_DAYS.parkingCommands)),
  ])) as { meta?: { changes?: number } }[];
  const changes = (result: { meta?: { changes?: number } } | undefined) => result?.meta?.changes ?? 0;
  return {
    records: changes(records),
    accessLogs: changes(accessLogs),
    parkingEvents: changes(parkingEvents),
    parkingCommands: changes(parkingCommands),
  };
}
