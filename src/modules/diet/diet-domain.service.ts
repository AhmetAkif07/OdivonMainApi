import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { TenantContext } from '../../shared/tenancy/tenant.context';

/** Root index: custom hostname → owning tenant (like `dietPublicSites` for slugs). */
export const DIET_PUBLIC_DOMAINS = 'dietPublicDomains';

const HOSTNAME = /^(?=.{4,253}$)(?!-)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/;
/** Our own hosts can never be claimed as a clinic domain. */
const RESERVED = /(^|\.)(odivon\.com|workers\.dev|pages\.dev|web\.app|firebaseapp\.com)$/;

/** `https://Www.Klinik.com/` → `www.klinik.com`; '' stays ''. Throws on anything that is not a hostname. */
export function normalizeDomain(input: string | undefined | null): string {
  const host = (input ?? '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/\.$/, '');
  if (!host) return '';
  if (!HOSTNAME.test(host) || RESERVED.test(host)) {
    throw new AppException(ErrorCode.DIET_RECORD_INVALID, 'Geçerli bir alan adı girin (ör. www.klinikadi.com).');
  }
  return host;
}

export interface DietDomainStatus {
  domain: string;
  /** Where the clinic points its CNAME. */
  target: string;
  /** Cloudflare for SaaS is configured: the hostname and its certificate are set up automatically. */
  managed: boolean;
  status: 'none' | 'pending' | 'active' | 'error' | 'manual';
  sslStatus: string | null;
  /** TXT record Cloudflare asks for when the CNAME alone cannot prove ownership. */
  verification: { name: string; value: string } | null;
  errors: string[];
}

interface CfHostname {
  id: string;
  hostname: string;
  status: string;
  ssl?: { status?: string; validation_errors?: { message?: string }[] };
  ownership_verification?: { type?: string; name?: string; value?: string };
  verification_errors?: string[];
}

/**
 * Clinic custom domains. With `DIET_CF_ZONE_ID` + `DIET_CF_API_TOKEN` (Cloudflare for SaaS on the
 * zone of `DIET_CUSTOM_DOMAIN_TARGET`), each domain gets a custom hostname (certificate) and a
 * Worker route to the `DIET_SITE_WORKER` (default `odivon-diet`). Without them the domain is only
 * recorded, and Odivon sets it up by hand.
 */
@Injectable()
export class DietDomainService {
  private readonly logger = new Logger(DietDomainService.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenant: TenantContext,
  ) {}

  target(): string {
    return process.env.DIET_CUSTOM_DOMAIN_TARGET?.trim() || 'siteler.odivon.com';
  }

  private cf(): { zone: string; token: string } | null {
    const zone = process.env.DIET_CF_ZONE_ID?.trim();
    const token = process.env.DIET_CF_API_TOKEN?.trim();
    return zone && token ? { zone, token } : null;
  }

  private ref(domain: string) {
    return this.firebase.db.collection(DIET_PUBLIC_DOMAINS).doc(domain);
  }

  /** Tenant that owns the domain, if any. */
  async owner(domain: string): Promise<string | null> {
    const snap = await this.ref(domain).get();
    return snap.exists ? ((snap.data()?.['tenantId'] as string | undefined) ?? null) : null;
  }

  /** Moves the current tenant's domain from `previous` to `next` ('' = none). */
  async move(previous: string, next: string): Promise<void> {
    const tenantId = this.tenant.getTenantId();
    if (next) {
      const owner = await this.owner(next);
      if (owner && owner !== tenantId) {
        throw new AppException(ErrorCode.DIET_PORTAL_CONFLICT, 'Bu alan adı başka bir klinik tarafından kullanılıyor.');
      }
      await this.ref(next).set({ tenantId, updatedAt: new Date().toISOString() });
      await this.register(next).catch((error: unknown) => this.logger.warn(`custom hostname ${next}: ${String(error)}`));
    }
    if (previous && previous !== next && (await this.owner(previous)) === tenantId) {
      await this.ref(previous).delete();
      await this.unregister(previous).catch((error: unknown) => this.logger.warn(`custom hostname ${previous}: ${String(error)}`));
    }
  }

  async status(domain: string): Promise<DietDomainStatus> {
    const base: DietDomainStatus = {
      domain,
      target: this.target(),
      managed: !!this.cf(),
      status: domain ? 'manual' : 'none',
      sslStatus: null,
      verification: null,
      errors: [],
    };
    if (!domain || !this.cf()) return base;
    try {
      const host = await this.find(domain);
      if (!host) return { ...base, status: 'pending', errors: ['Alan adı kaydı bekleniyor, birkaç dakika sonra tekrar bakın.'] };
      const active = host.status === 'active' && host.ssl?.status === 'active';
      const errors = [
        ...(host.verification_errors ?? []),
        ...(host.ssl?.validation_errors ?? []).map((e) => e.message ?? '').filter(Boolean),
      ];
      const v = host.ownership_verification;
      return {
        ...base,
        status: active ? 'active' : 'pending',
        sslStatus: host.ssl?.status ?? null,
        verification: !active && v?.name && v.value ? { name: v.name, value: v.value } : null,
        errors,
      };
    } catch (error) {
      return { ...base, status: 'error', errors: [String(error)] };
    }
  }

  // ---------- Cloudflare API ----------

  private async api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const cf = this.cf()!;
    const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${cf.zone}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${cf.token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
    });
    const body = (await response.json().catch(() => null)) as { success?: boolean; result?: T; errors?: { message?: string }[] } | null;
    if (!response.ok || !body?.success) {
      throw new Error(body?.errors?.map((e) => e.message).join('; ') || `Cloudflare ${response.status}`);
    }
    return body.result as T;
  }

  private async find(domain: string): Promise<CfHostname | null> {
    const list = await this.api<CfHostname[]>(`/custom_hostnames?hostname=${encodeURIComponent(domain)}`);
    return list.find((h) => h.hostname === domain) ?? null;
  }

  private async register(domain: string): Promise<void> {
    if (!this.cf()) return;
    if (!(await this.find(domain))) {
      await this.api('/custom_hostnames', {
        method: 'POST',
        body: JSON.stringify({ hostname: domain, ssl: { method: 'http', type: 'dv', settings: { min_tls_version: '1.2' } } }),
      });
    }
    const pattern = `${domain}/*`;
    const routes = await this.api<{ id: string; pattern: string }[]>('/workers/routes');
    if (!routes.some((r) => r.pattern === pattern)) {
      await this.api('/workers/routes', {
        method: 'POST',
        body: JSON.stringify({ pattern, script: process.env.DIET_SITE_WORKER?.trim() || 'odivon-diet' }),
      });
    }
  }

  private async unregister(domain: string): Promise<void> {
    if (!this.cf()) return;
    const host = await this.find(domain);
    if (host) await this.api(`/custom_hostnames/${host.id}`, { method: 'DELETE' });
    const routes = await this.api<{ id: string; pattern: string }[]>('/workers/routes');
    for (const r of routes.filter((x) => x.pattern === `${domain}/*`)) {
      await this.api(`/workers/routes/${r.id}`, { method: 'DELETE' });
    }
  }
}
