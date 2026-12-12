import { Injectable } from '@nestjs/common';
import { hasPermission, PermissionAction, PermissionResource } from '../../shared/authorization/permissions';
import { BaseDocument, createBaseFields } from '../../shared/firestore/base-document';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { DIET_COLLECTIONS as C, DietCollection } from './diet.constants';
import { DietRepository } from './diet.repository';
import { DietService } from './diet.service';
import {
  DIET_ACTIVITY_LEVELS,
  DIET_CHANNELS,
  DIET_CLIENT_CLINICAL_FIELDS,
  DIET_CLIENT_STATUSES,
  DIET_CONSULTATION_STATUSES,
  DIET_PLAN_STATUSES,
  DIET_PROGRAMS,
  DIET_REQUEST_STATUSES,
  DIET_REQUEST_TYPES,
  DIET_SEXES,
  DIET_TASK_CATEGORIES,
  DIET_TASK_STATUSES,
  DietAttachment,
  DietClient,
  DietConsultation,
  DietConversation,
  DietMeasurement,
  DietMessage,
  DietPlan,
  DietRequest,
  DietTask,
} from './diet.types';

/**
 * The web panel's workspace view of the `diet*` collections.
 *
 * The Angular panel keeps its records in signals shaped like `DietData` / `PortalData`. Instead of
 * one call per action it sends the records that changed since its last sync (`upsert` by id,
 * `delete` by id) and reads the whole workspace back. The records live in the same collections the
 * mobile app uses, so both clients see the same clients, measurements, plans and consultations.
 */

type Rec = Record<string, unknown>;

export interface DietWorkspaceKindChanges {
  upsert?: unknown[];
  delete?: unknown[];
}

export const DIET_WORKSPACE_KINDS = [
  'clients',
  'measurements',
  'plans',
  'consultations',
  'labs',
  'medications',
  'supplements',
  'glp1Profiles',
  'foods',
  'activity',
] as const;
export type DietWorkspaceKind = (typeof DIET_WORKSPACE_KINDS)[number];

export const DIET_PORTAL_WORKSPACE_KINDS = ['messages', 'tasks', 'requests', 'readMarkers'] as const;
export type DietPortalWorkspaceKind = (typeof DIET_PORTAL_WORKSPACE_KINDS)[number];

export interface DietWorkspaceResult {
  applied: number;
  rejected: { kind: string; id: string; reason: string }[];
}

/** Records per request; the panel sends bigger syncs in several requests. */
export const DIET_WORKSPACE_MAX_RECORDS = 500;
const MAX_RECORD_CHARS = 200_000;
const ACTIVITY_LIMIT = 200;
const MESSAGES_PER_CLIENT = 300;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const BASE_FIELDS = ['id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'deletedAt'] as const;

/** Free-form record kinds stored as they come from the panel (no mobile equivalent yet). */
const EXTRA_KINDS: Partial<Record<DietWorkspaceKind, { collection: DietCollection; idField: string }>> = {
  labs: { collection: C.labs, idField: 'id' },
  medications: { collection: C.medications, idField: 'id' },
  supplements: { collection: C.supplements, idField: 'id' },
  glp1Profiles: { collection: C.glp1Profiles, idField: 'clientId' },
  foods: { collection: C.foods, idField: 'id' },
  activity: { collection: C.activity, idField: 'id' },
};

const PERMISSION: Record<DietWorkspaceKind, PermissionResource | null> = {
  clients: 'dietClients',
  measurements: 'dietClinical',
  plans: 'dietClinical',
  consultations: 'dietSchedule',
  labs: 'dietClinical',
  medications: 'dietClinical',
  supplements: 'dietClinical',
  glp1Profiles: 'dietClinical',
  foods: 'dietClinical',
  activity: null,
};

class Rejected extends Error {}

// ---------- value helpers ----------

const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);
const has = (rec: Rec, key: string) => Object.prototype.hasOwnProperty.call(rec, key) && rec[key] !== undefined;

function text(value: unknown, max: number, fallback = ''): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : fallback;
}

function num(value: unknown, min = -1e9, max = 1e9): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function date(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return Number.isNaN(Date.parse(value)) ? null : value.trim().slice(0, 40);
}

function strings(value: unknown, max = 50): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim().slice(0, 200)).slice(0, max)
    : [];
}

/** Plain JSON copy (drops functions / undefined, which Firestore rejects). */
function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? null)) as T;
}

function stripBase(doc: Rec): Rec {
  const copy: Rec = { ...doc };
  for (const field of BASE_FIELDS) delete copy[field];
  return copy;
}

/** Attachments with a real URL (local blob/object URLs from the browser are dropped). */
function attachments(value: unknown): DietAttachment[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isRec)
    .filter((a) => typeof a['url'] === 'string' && /^https?:\/\//.test(a['url'] as string))
    .slice(0, 10)
    .map((a, i) => ({
      id: text(a['id'], 120) || `att-${i}`,
      name: text(a['name'], 200) || 'dosya',
      mimeType: text(a['mimeType'], 120) || 'application/octet-stream',
      sizeBytes: num(a['sizeBytes'], 0, 50_000_000) ?? 0,
      kind: a['kind'] === 'image' ? 'image' : 'file',
      url: text(a['url'], 2000),
    }));
}

@Injectable()
export class DietWorkspaceService {
  constructor(
    private readonly repo: DietRepository,
    private readonly tenant: TenantContext,
    private readonly diet: DietService,
  ) {}

  private can(resource: PermissionResource, action: PermissionAction): boolean {
    const user = this.tenant.getStore();
    return user.role === 'owner' || hasPermission(user.permissions, resource, action);
  }

  private staffName(): string {
    const user = this.tenant.getStore();
    return user.displayName?.trim() || user.email;
  }

  // ======================================================================
  // Diet workspace (clients, measurements, plans, consultations, extras)
  // ======================================================================

  async workspace() {
    const clinical = this.can('dietClinical', 'view');
    const schedule = this.can('dietSchedule', 'view');
    const none = Promise.resolve([] as never[]);
    const [clients, measurements, plans, consultations, labs, medications, supplements, glp1, foods, activity, foodMeta] =
      await Promise.all([
        this.repo.all<DietClient>(C.clients),
        clinical ? this.repo.all<DietMeasurement>(C.measurements) : none,
        clinical ? this.repo.all<DietPlan>(C.plans) : none,
        schedule ? this.repo.all<DietConsultation>(C.consultations) : none,
        clinical ? this.repo.all<BaseDocument>(C.labs) : none,
        clinical ? this.repo.all<BaseDocument>(C.medications) : none,
        clinical ? this.repo.all<BaseDocument>(C.supplements) : none,
        clinical ? this.repo.all<BaseDocument>(C.glp1Profiles) : none,
        this.repo.all<BaseDocument>(C.foods),
        this.repo.all<BaseDocument & { at?: string }>(C.activity),
        this.repo.readRaw<{ removedIds?: string[] }>(C.workspaceMeta, 'foods'),
      ]);
    const extra = (items: BaseDocument[]) => items.map((item) => stripBase(item as unknown as Rec));
    return {
      clients: clients.map((c) => this.toWebClient(c, clinical)),
      measurements: measurements.map(toWebMeasurement),
      plans: plans.map(toWebPlan),
      consultations: consultations.map((c) => toWebConsultation(c, clinical)),
      labs: labs.map((item) => ({ ...stripBase(item as unknown as Rec), id: item.id })),
      medications: medications.map((item) => ({ ...stripBase(item as unknown as Rec), id: item.id })),
      supplements: supplements.map((item) => ({ ...stripBase(item as unknown as Rec), id: item.id })),
      glp1Profiles: extra(glp1),
      foods: foods.map((item) => ({ ...stripBase(item as unknown as Rec), id: item.id })),
      removedFoodIds: foodMeta?.removedIds ?? [],
      activity: activity
        .sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))
        .slice(0, ACTIVITY_LIMIT)
        .map((item) => ({ ...stripBase(item as unknown as Rec), id: item.id })),
      serverTime: new Date().toISOString(),
    };
  }

  private toWebClient(c: DietClient, clinical: boolean): Rec {
    const out: Rec = {
      id: c.id,
      firstName: c.firstName,
      lastName: c.lastName,
      email: c.email ?? '',
      phone: c.phone ?? '',
      birthDate: c.birthDate ?? '',
      sex: c.sex,
      heightCm: c.heightCm,
      startWeightKg: c.startWeightKg,
      targetWeightKg: c.targetWeightKg,
      activity: c.activity,
      program: c.program,
      conditions: c.conditions ?? [],
      allergies: c.allergies ?? [],
      consentAt: c.consentAt ?? null,
      status: c.status,
      createdAt: c.createdAt,
      waistCm: c.waistCm ?? null,
      hipCm: c.hipCm ?? null,
      bodyFatPct: c.bodyFatPct ?? null,
      waterTargetL: c.waterTargetL ?? null,
      clinicalNotes: c.clinicalNotes ?? '',
    };
    if (c.packageId !== undefined) out['packageId'] = c.packageId;
    if (c.packageTitle !== undefined) out['packageTitle'] = c.packageTitle;
    if (c.packagePriceTl !== undefined) out['packagePriceTl'] = c.packagePriceTl;
    if (c.packageSessions !== undefined) out['packageSessions'] = c.packageSessions;
    if (!clinical) for (const field of DIET_CLIENT_CLINICAL_FIELDS) delete out[field];
    return out;
  }

  async applyChanges(body: unknown): Promise<DietWorkspaceResult> {
    const result: DietWorkspaceResult = { applied: 0, rejected: [] };
    const changes = isRec(body) ? body : {};
    let budget = DIET_WORKSPACE_MAX_RECORDS;
    const touchedClients = new Set<string>();
    // Clients first, so records of a client created in the same sync find it.
    for (const kind of DIET_WORKSPACE_KINDS) {
      const entry = changes[kind];
      if (!isRec(entry)) continue;
      const upserts = Array.isArray(entry['upsert']) ? entry['upsert'] : [];
      const deletes = Array.isArray(entry['delete']) ? entry['delete'] : [];
      for (const record of upserts) {
        if (budget-- <= 0) break;
        const id = isRec(record) ? String(record[kind === 'glp1Profiles' ? 'clientId' : 'id'] ?? '') : '';
        try {
          if (!isRec(record) || !ID.test(id)) throw new Rejected('Geçersiz kayıt kimliği.');
          if (JSON.stringify(record).length > MAX_RECORD_CHARS) throw new Rejected('Kayıt çok büyük.');
          await this.upsert(kind, id, record, touchedClients);
          result.applied++;
        } catch (error) {
          result.rejected.push({ kind, id, reason: reason(error) });
        }
      }
      for (const raw of deletes) {
        if (budget-- <= 0) break;
        const id = String(raw ?? '');
        try {
          if (!ID.test(id)) throw new Rejected('Geçersiz kayıt kimliği.');
          await this.remove(kind, id, touchedClients);
          result.applied++;
        } catch (error) {
          result.rejected.push({ kind, id, reason: reason(error) });
        }
      }
    }
    for (const clientId of touchedClients) {
      const client = await this.repo.find<DietClient>(C.clients, clientId);
      if (client) await this.diet.syncLatestMeasurement(client);
    }
    return result;
  }

  private assertCan(kind: DietWorkspaceKind, action: PermissionAction) {
    const resource = PERMISSION[kind];
    if (resource && !this.can(resource, action)) throw new Rejected(`Yetki yok (${resource}:${action}).`);
  }

  private async requireClient(clientId: unknown): Promise<string> {
    const id = typeof clientId === 'string' ? clientId : '';
    if (!ID.test(id) || !(await this.repo.find<DietClient>(C.clients, id))) throw new Rejected('Danışan bulunamadı.');
    return id;
  }

  private async upsert(kind: DietWorkspaceKind, id: string, rec: Rec, touchedClients: Set<string>) {
    switch (kind) {
      case 'clients':
        return this.upsertClient(id, rec);
      case 'measurements': {
        const clientId = await this.upsertMeasurement(id, rec);
        touchedClients.add(clientId);
        return;
      }
      case 'plans':
        return this.upsertPlan(id, rec);
      case 'consultations':
        return this.upsertConsultation(id, rec);
      default:
        return this.upsertExtra(kind, id, rec);
    }
  }

  private async remove(kind: DietWorkspaceKind, id: string, touchedClients: Set<string>) {
    this.assertCan(kind, 'delete');
    const collection = kindCollection(kind);
    const current = await this.repo.find<BaseDocument & { clientId?: string }>(collection, id);
    if (kind === 'foods') await this.markFoodRemoved(id, true);
    if (!current) return;
    await this.repo.softDelete(collection, current);
    if (kind === 'measurements' && current.clientId) touchedClients.add(current.clientId);
  }

  private async upsertClient(id: string, rec: Rec) {
    const current = await this.repo.find<DietClient>(C.clients, id);
    this.assertCan('clients', current ? 'update' : 'create');
    const patch: Partial<DietClient> = {};
    if (has(rec, 'firstName')) patch.firstName = text(rec['firstName'], 80);
    if (has(rec, 'lastName')) patch.lastName = text(rec['lastName'], 80);
    if (has(rec, 'email')) patch.email = text(rec['email'], 200).toLowerCase();
    if (has(rec, 'phone')) patch.phone = text(rec['phone'], 40);
    if (has(rec, 'birthDate')) patch.birthDate = date(rec['birthDate']);
    if (has(rec, 'sex')) patch.sex = oneOf(rec['sex'], DIET_SEXES, current?.sex ?? 'female');
    if (has(rec, 'heightCm')) patch.heightCm = num(rec['heightCm'], 0, 300) ?? current?.heightCm ?? 0;
    if (has(rec, 'startWeightKg')) patch.startWeightKg = num(rec['startWeightKg'], 0, 400) ?? current?.startWeightKg ?? 0;
    if (has(rec, 'targetWeightKg')) patch.targetWeightKg = num(rec['targetWeightKg'], 0, 400) ?? current?.targetWeightKg ?? 0;
    if (has(rec, 'activity')) patch.activity = oneOf(rec['activity'], DIET_ACTIVITY_LEVELS, current?.activity ?? 'light');
    if (has(rec, 'program')) patch.program = oneOf(rec['program'], DIET_PROGRAMS, current?.program ?? 'healthy');
    if (has(rec, 'consentAt')) patch.consentAt = date(rec['consentAt']);
    if (has(rec, 'status')) patch.status = oneOf(rec['status'], DIET_CLIENT_STATUSES, current?.status ?? 'active');
    if (has(rec, 'packageId')) patch.packageId = text(rec['packageId'], 128);
    if (has(rec, 'packageTitle')) patch.packageTitle = text(rec['packageTitle'], 200);
    if (has(rec, 'packagePriceTl')) patch.packagePriceTl = num(rec['packagePriceTl'], 0, 10_000_000);
    if (has(rec, 'packageSessions')) patch.packageSessions = num(rec['packageSessions'], 0, 1000);
    if (has(rec, 'waterTargetL')) patch.waterTargetL = num(rec['waterTargetL'], 0, 10);
    // Health fields only for staff allowed to edit clinical data; others keep the stored values.
    if (this.can('dietClinical', 'update')) {
      if (has(rec, 'conditions')) patch.conditions = strings(rec['conditions']);
      if (has(rec, 'allergies')) patch.allergies = strings(rec['allergies']);
      if (has(rec, 'clinicalNotes')) patch.clinicalNotes = text(rec['clinicalNotes'], 5000);
      if (has(rec, 'waistCm')) patch.waistCm = num(rec['waistCm'], 0, 300);
      if (has(rec, 'hipCm')) patch.hipCm = num(rec['hipCm'], 0, 300);
      if (has(rec, 'bodyFatPct')) patch.bodyFatPct = num(rec['bodyFatPct'], 0, 100);
    }
    if (current) {
      const next: DietClient = { ...current, ...patch };
      if (patch.startWeightKg !== undefined && !current.lastMeasuredAt) next.currentWeightKg = patch.startWeightKg;
      await this.repo.save(C.clients, next);
      return;
    }
    if (!patch.firstName && !patch.lastName) throw new Rejected('Danışan adı gerekli.');
    const start = patch.startWeightKg ?? 0;
    const created = await this.repo.create<DietClient>(
      C.clients,
      {
        firstName: patch.firstName ?? '',
        lastName: patch.lastName ?? '',
        email: patch.email ?? '',
        phone: patch.phone ?? '',
        birthDate: patch.birthDate ?? null,
        sex: patch.sex ?? 'female',
        heightCm: patch.heightCm ?? 0,
        startWeightKg: start,
        targetWeightKg: patch.targetWeightKg ?? start,
        currentWeightKg: start,
        lastMeasuredAt: null,
        activity: patch.activity ?? 'light',
        program: patch.program ?? 'healthy',
        conditions: patch.conditions ?? [],
        allergies: patch.allergies ?? [],
        consentAt: patch.consentAt ?? null,
        status: patch.status ?? 'active',
        dietitianId: this.repo.userId(),
        waistCm: patch.waistCm ?? null,
        hipCm: patch.hipCm ?? null,
        bodyFatPct: patch.bodyFatPct ?? null,
        waterTargetL: patch.waterTargetL ?? null,
        clinicalNotes: patch.clinicalNotes ?? '',
        ...(patch.packageId !== undefined ? { packageId: patch.packageId } : {}),
        ...(patch.packageTitle !== undefined ? { packageTitle: patch.packageTitle } : {}),
        ...(patch.packagePriceTl !== undefined ? { packagePriceTl: patch.packagePriceTl } : {}),
        ...(patch.packageSessions !== undefined ? { packageSessions: patch.packageSessions } : {}),
      },
      { id },
    );
    // Keep the panel's original creation date (records moved from the browser on first sync).
    const createdAt = date(rec['createdAt']);
    if (createdAt && createdAt !== created.createdAt) await this.repo.collection(C.clients).doc(id).set({ ...created, createdAt });
  }

  private async upsertMeasurement(id: string, rec: Rec): Promise<string> {
    const current = await this.repo.find<DietMeasurement>(C.measurements, id);
    this.assertCan('measurements', current ? 'update' : 'create');
    const clientId = current?.clientId ?? (await this.requireClient(rec['clientId']));
    const optional = (key: string, min: number, max: number) =>
      has(rec, key) ? num(rec[key], min, max) : ((current as unknown as Rec | null)?.[key] as number | null | undefined) ?? null;
    const weightKg = has(rec, 'weightKg') ? num(rec['weightKg'], 0, 400) : (current?.weightKg ?? null);
    if (!weightKg) throw new Rejected('Kilo değeri gerekli.');
    const fields: Omit<DietMeasurement, keyof BaseDocument> = {
      clientId,
      date: (has(rec, 'date') ? date(rec['date']) : null) ?? current?.date ?? new Date().toISOString(),
      weightKg,
      waistCm: optional('waistCm', 0, 300),
      hipCm: optional('hipCm', 0, 300),
      bodyFatPct: optional('bodyFatPct', 0, 100),
      muscleMassKg: optional('muscleMassKg', 0, 300),
      visceralFatRating: optional('visceralFatRating', 0, 100),
      bodyWaterPct: optional('bodyWaterPct', 0, 100),
      metabolicAge: optional('metabolicAge', 0, 150),
      ecwTbwRatio: optional('ecwTbwRatio', 0, 1),
      phaseAngleDeg: optional('phaseAngleDeg', 0, 30),
      neckCm: optional('neckCm', 0, 200),
      armCm: optional('armCm', 0, 200),
      thighCm: optional('thighCm', 0, 200),
      note: has(rec, 'note') ? text(rec['note'], 2000) : (current?.note ?? ''),
      source: rec['source'] === 'member' ? 'member' : (current?.source ?? 'dietitian'),
    };
    if (current) await this.repo.save(C.measurements, { ...current, ...fields });
    else await this.repo.create<DietMeasurement>(C.measurements, fields, { id });
    return clientId;
  }

  private async upsertPlan(id: string, rec: Rec) {
    const current = await this.repo.find<DietPlan>(C.plans, id);
    this.assertCan('plans', current ? 'update' : 'create');
    const clientId = current?.clientId ?? (await this.requireClient(rec['clientId']));
    const pick = <K extends keyof DietPlan>(key: K, value: DietPlan[K], fallback: DietPlan[K]): DietPlan[K] =>
      has(rec, key as string) ? value : (current?.[key] ?? fallback);
    const fields: Omit<DietPlan, keyof BaseDocument> = {
      clientId,
      title: pick('title', text(rec['title'], 200), '') || 'Beslenme planı',
      startDate: pick('startDate', text(rec['startDate'], 40), ''),
      endDate: pick('endDate', text(rec['endDate'], 40), ''),
      kcal: pick('kcal', num(rec['kcal'], 0, 20_000) ?? 0, 0),
      proteinPct: pick('proteinPct', num(rec['proteinPct'], 0, 100) ?? 0, 0),
      carbPct: pick('carbPct', num(rec['carbPct'], 0, 100) ?? 0, 0),
      fatPct: pick('fatPct', num(rec['fatPct'], 0, 100) ?? 0, 0),
      meals: pick('meals', Array.isArray(rec['meals']) ? json(rec['meals'].filter(isRec).slice(0, 50)) as unknown as DietPlan['meals'] : [], []),
      status: pick('status', oneOf(rec['status'], DIET_PLAN_STATUSES, current?.status ?? 'draft'), 'draft'),
      notes: pick('notes', text(rec['notes'], 5000), ''),
    };
    if (current) await this.repo.save(C.plans, { ...current, ...fields });
    else await this.repo.create<DietPlan>(C.plans, fields, { id });
  }

  private async upsertConsultation(id: string, rec: Rec) {
    const current = await this.repo.find<DietConsultation>(C.consultations, id);
    this.assertCan('consultations', current ? 'update' : 'create');
    const clientId = current?.clientId ?? (await this.requireClient(rec['clientId']));
    const clinical = this.can('dietClinical', 'update');
    const at = (has(rec, 'at') ? date(rec['at']) : null) ?? current?.at;
    if (!at) throw new Rejected('Görüşme zamanı gerekli.');
    const fields: Omit<DietConsultation, keyof BaseDocument> = {
      clientId,
      dietitianId: current?.dietitianId ?? this.repo.userId(),
      at,
      durationMin: current?.durationMin ?? (num(rec['durationMin'], 5, 600) ?? 45),
      channel: has(rec, 'channel') ? oneOf(rec['channel'], DIET_CHANNELS, current?.channel ?? 'clinic') : (current?.channel ?? 'clinic'),
      status: has(rec, 'status')
        ? oneOf(rec['status'], DIET_CONSULTATION_STATUSES, current?.status ?? 'scheduled')
        : (current?.status ?? 'scheduled'),
      adherence: clinical && has(rec, 'adherence') ? num(rec['adherence'], 0, 5) : (current?.adherence ?? null),
      notes: clinical && has(rec, 'notes') ? text(rec['notes'], 5000) : (current?.notes ?? ''),
      nextAction: has(rec, 'nextAction') ? text(rec['nextAction'], 1000) : (current?.nextAction ?? ''),
    };
    if (current) await this.repo.save(C.consultations, { ...current, ...fields });
    else await this.repo.create<DietConsultation>(C.consultations, fields, { id });
  }

  private async upsertExtra(kind: DietWorkspaceKind, id: string, rec: Rec) {
    const config = EXTRA_KINDS[kind];
    if (!config) throw new Rejected('Bilinmeyen kayıt türü.');
    const current = await this.repo.find<BaseDocument>(config.collection, id);
    this.assertCan(kind, current ? 'update' : 'create');
    if (kind !== 'foods' && kind !== 'activity') await this.requireClient(rec['clientId']);
    const data = stripBase(json(rec));
    if (current) {
      await this.repo.save(config.collection, { ...createBaseFields(id, this.repo.userId()), ...current, ...data, id } as BaseDocument, {
        audit: kind !== 'activity',
      });
    } else {
      await this.repo.create(config.collection, data as Omit<BaseDocument, keyof BaseDocument>, { id, audit: kind !== 'activity' });
    }
    if (kind === 'foods') await this.markFoodRemoved(id, false);
  }

  /** Built-in foods live in the panel's code; deleting one is remembered by id. */
  private async markFoodRemoved(id: string, removed: boolean) {
    const meta = (await this.repo.readRaw<{ removedIds?: string[] }>(C.workspaceMeta, 'foods')) ?? {};
    const ids = new Set(meta.removedIds ?? []);
    if (removed === ids.has(id)) return;
    if (removed) ids.add(id);
    else ids.delete(id);
    await this.repo.writeRaw(C.workspaceMeta, 'foods', { removedIds: [...ids].slice(-2000) });
  }

  // ======================================================================
  // Portal workspace (messages, tasks, requests, read markers)
  // ======================================================================

  async portalWorkspace(since?: string) {
    const [clients, conversations, tasks, requests] = await Promise.all([
      this.repo.all<DietClient>(C.clients),
      this.repo.all<DietConversation>(C.conversations),
      this.repo.all<DietTask>(C.tasks),
      this.repo.all<DietRequest>(C.requests),
    ]);
    const known = new Set(clients.map((c) => c.id));
    const from = since && date(since) ? since : null;
    const chats = conversations.filter(
      (c) => known.has(c.clientId) && c.lastMessageAt && (!from || c.lastMessageAt > from),
    );
    const perClient = await Promise.all(
      chats.map(async (c) => {
        const items = await this.repo.clientMessages<DietMessage>(c.clientId);
        return items.sort((a, b) => a.at.localeCompare(b.at)).slice(-MESSAGES_PER_CLIENT);
      }),
    );
    return {
      partial: Boolean(from),
      access: clients
        .filter((c) => c.portal)
        .map((c) => ({
          clientId: c.id,
          status: c.portal!.status,
          invitedAt: c.portal!.invitedAt ?? null,
          activatedAt: c.portal!.activatedAt ?? null,
        })),
      messages: perClient.flat().map((m) => ({
        id: m.id,
        clientId: m.clientId,
        author: m.author,
        authorName: m.authorName,
        body: m.body,
        at: m.at,
        attachments: m.attachments ?? [],
        ...(m.taskId ? { taskId: m.taskId } : {}),
        ...(m.requestId ? { requestId: m.requestId } : {}),
      })),
      tasks: tasks
        .filter((t) => known.has(t.clientId))
        .map((t) => ({
          id: t.id,
          clientId: t.clientId,
          title: t.title,
          description: t.description,
          category: t.category,
          dueDate: t.dueDate,
          status: t.status,
          createdAt: t.createdAt,
          completedAt: t.completedAt,
          completionNote: t.completionNote,
          attachments: t.attachments ?? [],
        })),
      requests: requests
        .filter((r) => known.has(r.clientId))
        .map((r) => ({
          id: r.id,
          clientId: r.clientId,
          type: r.type,
          subject: r.subject,
          detail: r.detail,
          status: r.status,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          response: r.response,
          attachments: r.attachments ?? [],
          ...(r.preferredDate ? { preferredDate: r.preferredDate } : {}),
          ...(r.preferredTime ? { preferredTime: r.preferredTime } : {}),
          ...(r.preferredChannel ? { preferredChannel: r.preferredChannel } : {}),
        })),
      readMarkers: conversations
        .filter((c) => known.has(c.clientId))
        .map((c) => ({ clientId: c.clientId, dietitianReadAt: c.staffReadAt ?? null, memberReadAt: c.memberReadAt ?? null })),
      serverTime: new Date().toISOString(),
    };
  }

  async applyPortalChanges(body: unknown): Promise<DietWorkspaceResult> {
    const result: DietWorkspaceResult = { applied: 0, rejected: [] };
    const changes = isRec(body) ? body : {};
    let budget = DIET_WORKSPACE_MAX_RECORDS;
    // Tasks and requests before messages: a message may announce a task created in the same sync.
    for (const kind of ['tasks', 'requests', 'messages', 'readMarkers'] as const) {
      const entry = changes[kind];
      if (!isRec(entry)) continue;
      const upserts = Array.isArray(entry['upsert']) ? entry['upsert'] : [];
      const deletes = kind === 'tasks' && Array.isArray(entry['delete']) ? entry['delete'] : [];
      for (const record of upserts) {
        if (budget-- <= 0) break;
        const id = isRec(record) ? String(record[kind === 'readMarkers' ? 'clientId' : 'id'] ?? '') : '';
        try {
          if (!isRec(record) || !ID.test(id)) throw new Rejected('Geçersiz kayıt kimliği.');
          if (JSON.stringify(record).length > MAX_RECORD_CHARS) throw new Rejected('Kayıt çok büyük.');
          if (kind === 'tasks') await this.upsertTask(id, record);
          else if (kind === 'requests') await this.upsertRequest(id, record);
          else if (kind === 'messages') await this.addMessage(id, record);
          else await this.markRead(id, record);
          result.applied++;
        } catch (error) {
          result.rejected.push({ kind, id, reason: reason(error) });
        }
      }
      for (const raw of deletes) {
        if (budget-- <= 0) break;
        const id = String(raw ?? '');
        try {
          if (!ID.test(id)) throw new Rejected('Geçersiz kayıt kimliği.');
          if (!this.can('dietMessages', 'delete')) throw new Rejected('Yetki yok (dietMessages:delete).');
          const task = await this.repo.find<DietTask>(C.tasks, id);
          if (task) await this.repo.softDelete(C.tasks, task);
          result.applied++;
        } catch (error) {
          result.rejected.push({ kind, id, reason: reason(error) });
        }
      }
    }
    return result;
  }

  private assertMessages(action: PermissionAction) {
    if (!this.can('dietMessages', action)) throw new Rejected(`Yetki yok (dietMessages:${action}).`);
  }

  private async upsertTask(id: string, rec: Rec) {
    const current = await this.repo.find<DietTask>(C.tasks, id);
    this.assertMessages(current ? 'update' : 'create');
    const clientId = current?.clientId ?? (await this.requireClient(rec['clientId']));
    const status = has(rec, 'status') ? oneOf(rec['status'], DIET_TASK_STATUSES, current?.status ?? 'open') : (current?.status ?? 'open');
    const fields: Omit<DietTask, keyof BaseDocument> = {
      clientId,
      title: (has(rec, 'title') ? text(rec['title'], 200) : current?.title) || 'Görev',
      description: has(rec, 'description') ? text(rec['description'], 4000) : (current?.description ?? ''),
      category: has(rec, 'category')
        ? oneOf(rec['category'], DIET_TASK_CATEGORIES, current?.category ?? 'other')
        : (current?.category ?? 'other'),
      dueDate: has(rec, 'dueDate') ? date(rec['dueDate']) : (current?.dueDate ?? null),
      status,
      completedAt: status === 'done' ? ((has(rec, 'completedAt') ? date(rec['completedAt']) : null) ?? current?.completedAt ?? new Date().toISOString()) : null,
      completionNote: status === 'done' ? (has(rec, 'completionNote') ? text(rec['completionNote'], 4000) : (current?.completionNote ?? '')) : '',
      attachments: current?.attachments?.length ? current.attachments : attachments(rec['attachments']),
    };
    if (current) await this.repo.save(C.tasks, { ...current, ...fields });
    else await this.repo.create<DietTask>(C.tasks, fields, { id });
  }

  private async upsertRequest(id: string, rec: Rec) {
    const current = await this.repo.find<DietRequest>(C.requests, id);
    this.assertMessages(current ? 'update' : 'create');
    if (current) {
      await this.repo.save(C.requests, {
        ...current,
        status: has(rec, 'status') ? oneOf(rec['status'], DIET_REQUEST_STATUSES, current.status) : current.status,
        response: has(rec, 'response') ? text(rec['response'], 4000) : current.response,
      });
      return;
    }
    const clientId = await this.requireClient(rec['clientId']);
    await this.repo.create<DietRequest>(
      C.requests,
      {
        clientId,
        type: oneOf(rec['type'], DIET_REQUEST_TYPES, 'other'),
        subject: text(rec['subject'], 200) || 'Talep',
        detail: text(rec['detail'], 4000),
        status: oneOf(rec['status'], DIET_REQUEST_STATUSES, 'open'),
        response: text(rec['response'], 4000),
        attachments: attachments(rec['attachments']),
        preferredDate: text(rec['preferredDate'], 40) || null,
        preferredTime: text(rec['preferredTime'], 10) || null,
        preferredChannel: rec['preferredChannel'] ? oneOf(rec['preferredChannel'], DIET_CHANNELS, 'clinic') : null,
      },
      { id },
    );
  }

  /** Staff messages written on the panel; messages are never edited, a known id is skipped. */
  private async addMessage(id: string, rec: Rec) {
    this.assertMessages('create');
    const author = rec['author'];
    if (author !== 'dietitian' && author !== 'system') throw new Rejected('Panelden yalnız personel mesajı gönderilebilir.');
    const clientId = await this.requireClient(rec['clientId']);
    const existing = await this.repo.clientMessages<DietMessage>(clientId);
    if (existing.some((m) => m.id === id)) return;
    const files = attachments(rec['attachments']);
    const body = text(rec['body'], 4000) || (files.length ? '' : '📎 Ek dosya');
    await this.diet.postMessage(clientId, author, text(rec['authorName'], 120) || this.staffName(), body, {
      attachments: files,
      taskId: text(rec['taskId'], 128) || undefined,
      requestId: text(rec['requestId'], 128) || undefined,
      id,
    });
  }

  private async markRead(clientId: string, rec: Rec) {
    this.assertMessages('view');
    if (!date(rec['dietitianReadAt'])) return;
    await this.requireClient(clientId);
    await this.diet.markConversationRead(clientId);
  }

  // ======================================================================
  // Finance workspace (panel-only bookkeeping state, one document)
  // ======================================================================

  async finance() {
    const doc = await this.repo.readRaw<{ state?: unknown }>(C.workspaceMeta, 'finance');
    return doc?.state ?? null;
  }

  async saveFinance(body: unknown) {
    if (!isRec(body)) throw new Rejected('Geçersiz veri.');
    await this.repo.writeRaw(C.workspaceMeta, 'finance', {
      state: json(body),
      updatedAt: new Date().toISOString(),
      updatedBy: this.repo.userId(),
    });
    return { saved: true };
  }
}

function kindCollection(kind: DietWorkspaceKind): DietCollection {
  switch (kind) {
    case 'clients':
      return C.clients;
    case 'measurements':
      return C.measurements;
    case 'plans':
      return C.plans;
    case 'consultations':
      return C.consultations;
    default:
      return EXTRA_KINDS[kind]!.collection;
  }
}

function reason(error: unknown): string {
  if (error instanceof Rejected) return error.message;
  return error instanceof Error ? error.message.slice(0, 200) : 'Kaydedilemedi.';
}

function toWebMeasurement(m: DietMeasurement): Rec {
  const out: Rec = {
    id: m.id,
    clientId: m.clientId,
    date: m.date,
    weightKg: m.weightKg,
    waistCm: m.waistCm ?? null,
    hipCm: m.hipCm ?? null,
    bodyFatPct: m.bodyFatPct ?? null,
    note: m.note ?? '',
    source: m.source ?? 'dietitian',
  };
  for (const key of ['muscleMassKg', 'visceralFatRating', 'bodyWaterPct', 'metabolicAge', 'ecwTbwRatio', 'phaseAngleDeg', 'neckCm', 'armCm', 'thighCm'] as const) {
    const value = m[key];
    if (value !== undefined && value !== null) out[key] = value;
  }
  return out;
}

function toWebPlan(p: DietPlan): Rec {
  return {
    id: p.id,
    clientId: p.clientId,
    title: p.title,
    startDate: p.startDate,
    endDate: p.endDate,
    kcal: p.kcal,
    proteinPct: p.proteinPct,
    carbPct: p.carbPct,
    fatPct: p.fatPct,
    meals: p.meals ?? [],
    status: p.status,
    notes: p.notes ?? '',
  };
}

function toWebConsultation(c: DietConsultation, clinical: boolean): Rec {
  return {
    id: c.id,
    clientId: c.clientId,
    at: c.at,
    channel: c.channel,
    status: c.status,
    adherence: clinical ? (c.adherence ?? null) : null,
    notes: clinical ? (c.notes ?? '') : '',
    nextAction: c.nextAction ?? '',
  };
}
