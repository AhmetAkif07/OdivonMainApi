import { PermissionMap } from '../../shared/authorization/permissions';

export const KIDS_COLLECTIONS = {
  records: 'kidsRecords',
  snapshots: 'kidsSnapshots',
  audit: 'kidsAuditLogs',
} as const;

const viewer: PermissionMap = { kidsRecords: ['view', 'export'] };
const editor: PermissionMap = { kidsRecords: ['view', 'create', 'update', 'export'] };

export const KIDS_ROLE_TEMPLATES = [
  { key: 'kids-viewer', label: 'Çocuk Ürünleri Görüntüleyici', permissions: viewer },
  { key: 'kids-editor', label: 'Çocuk Ürünleri Uyumluluk Uzmanı', permissions: editor },
  {
    key: 'kids-manager',
    label: 'Çocuk Ürünleri Uyumluluk Yöneticisi',
    permissions: {
      kidsRecords: ['view', 'create', 'update', 'delete', 'export', 'approve'],
    } satisfies PermissionMap,
  },
] as const;

export const KIDS_AUDIT_EVENTS = {
  created: 'kids.record.created',
  updated: 'kids.record.updated',
  archived: 'kids.record.archived',
  restored: 'kids.record.restored',
  settingsUpdated: 'kids.settings.updated',
} as const;

export const KIDS_RECORD_KINDS = [
  'products',
  'age-grades',
  'test-reports',
  'warnings',
  'traceability',
] as const;

export const KIDS_PLAN_LIMITS = {
  starter: { records: 100, users: 3, advancedReports: false },
  pro: { records: 1_500, users: 15, advancedReports: true },
  enterprise: { records: null, users: null, advancedReports: true },
} as const;
