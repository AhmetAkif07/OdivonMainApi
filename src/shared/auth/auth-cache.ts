import { DocumentData } from 'firebase-admin/firestore';
import { TtlCache } from '../cache/ttl-cache';
import { onDocumentsWritten } from '../firestore/firestore-usage';
import { PermissionMap } from '../authorization/permissions';

/**
 * Per-isolate caches for what the guards read on every request (Faz 1.1). Before them a panel
 * request cost 2–4 Firestore reads (users/{uid}, its roles, tenants/{id}, platformAdmins/{uid})
 * and an RSA signature check of the ID token.
 *
 * Freshness: a write made through this API drops the affected entries in the isolate that made it
 * (onDocumentsWritten, hooked at the SDK commit). Other isolates see the change within
 * AUTH_CACHE_MS: that is the longest a deactivated user, a removed role or an expired subscription
 * can still pass there. Firestore Console edits and scripts are covered by the same bound.
 */
export const AUTH_CACHE_MS = 30_000;
/** Subscription state changes with payments and daily expiry: a minute is plenty. */
export const TENANT_CACHE_MS = 60_000;
/** Verified ID tokens, never past their own `exp`. */
export const TOKEN_CACHE_MS = 10 * 60_000;

const found = (value: unknown) => value !== null && value !== undefined;

/** users/{uid} data; "not found" is not cached (a profile created right after must be seen). */
export const profileCache = new TtlCache<DocumentData | null>(AUTH_CACHE_MS, 5000, found);
/** Merged permissions of a tenant's roles, keyed `<tenantId>|<sorted roleIds>`. */
export const permissionCache = new TtlCache<PermissionMap>(AUTH_CACHE_MS, 5000);
/** tenants/{id} data for the subscription guard. */
export const tenantCache = new TtlCache<DocumentData | null>(TENANT_CACHE_MS, 2000, found);
/** platformAdmins/{uid} data. */
export const platformAdminCache = new TtlCache<DocumentData | null>(AUTH_CACHE_MS, 200, found);
/** Parking agent principal + branches, keyed `<agentId>|<token hash>`; only successes are kept. */
export const parkingAgentCache = new TtlCache<unknown>(AUTH_CACHE_MS, 500, found);

export function permissionKey(tenantId: string, roleIds: string[]): string {
  return `${tenantId}|${[...new Set(roleIds.filter(Boolean))].sort().join(',')}`;
}

/** Drops the entries a written document path can affect. */
export function invalidateAuthCaches(paths: string[]): void {
  for (const path of paths) {
    const [root, id, sub] = path.split('/');
    if (!id) continue;
    if (root === 'users') profileCache.delete(id);
    else if (root === 'platformAdmins') platformAdminCache.delete(id);
    else if (root === 'parkingAgentIndex') parkingAgentCache.deleteWhere((key) => key.startsWith(`${id}|`));
    else if (root === 'tenants') {
      if (!sub) tenantCache.delete(id);
      else if (sub === 'roles') permissionCache.deleteWhere((key) => key.startsWith(`${id}|`));
      else if (sub === 'parkingDeviceAgents' || sub === 'parkingLanes') parkingAgentCache.clear();
    }
  }
}

onDocumentsWritten(invalidateAuthCaches);

export function resetAuthCaches(): void {
  profileCache.clear();
  permissionCache.clear();
  tenantCache.clear();
  platformAdminCache.clear();
  parkingAgentCache.clear();
  tokenCache.clear();
}

// ------------------------------------------------------------------------------------- ID tokens

interface CachedToken<T> {
  decoded: T;
  expiresAt: number;
}

/**
 * Verified ID tokens by the token string. A panel sends the same token for up to an hour; checking
 * its RSA signature once per isolate instead of per request saves Worker CPU. The entry never
 * outlives the token's `exp`, and the session-age check still runs on every request.
 */
class TokenCache<T extends { exp?: number }> {
  private readonly entries = new Map<string, CachedToken<T>>();

  constructor(private readonly maxEntries = 2000) {}

  get(token: string, now = Date.now()): T | null {
    const hit = this.entries.get(token);
    if (!hit) return null;
    if (hit.expiresAt <= now) {
      this.entries.delete(token);
      return null;
    }
    return hit.decoded;
  }

  set(token: string, decoded: T, now = Date.now()): void {
    const exp = typeof decoded.exp === 'number' ? decoded.exp * 1000 : now;
    const expiresAt = Math.min(exp, now + TOKEN_CACHE_MS);
    if (expiresAt <= now) return;
    if (this.entries.size >= this.maxEntries) {
      let drop = Math.ceil(this.maxEntries / 10);
      for (const key of this.entries.keys()) {
        this.entries.delete(key);
        if (--drop <= 0) break;
      }
    }
    this.entries.set(token, { decoded, expiresAt });
  }

  clear(): void {
    this.entries.clear();
  }
}

export const tokenCache = new TokenCache<{ exp?: number } & Record<string, unknown>>();
