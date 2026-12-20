export type KidsRecordKind =
  | 'products'
  | 'age-grades'
  | 'test-reports'
  | 'warnings'
  | 'traceability';

export type KidsRecordStatus = 'draft' | 'active' | 'pending' | 'approved' | 'blocked';
export type KidsRecordPriority = 'normal' | 'high' | 'critical';

export interface KidsRecord {
  id: string;
  tenantId: string;
  kind: KidsRecordKind;
  name: string;
  code: string;
  category: string | null;
  location: string;
  department: string | null;
  primaryValue: string | null;
  secondaryValue: string | null;
  manufacturer: string | null;
  serialNumber: string | null;
  owner: string | null;
  dueDate: string | null;
  priority: KidsRecordPriority;
  reference: string | null;
  notes: string | null;
  documentRefs: string[];
  status: KidsRecordStatus;
  version: number;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  archivedAt: string | null;
  archivedBy: string | null;
}

export interface KidsWorkspaceSettings {
  companyName: string;
  region: string;
  notifications: {
    criticalAlerts: boolean;
    weeklyDigest: boolean;
    productUpdates: boolean;
  };
  updatedAt: string | null;
  updatedBy: string | null;
}
