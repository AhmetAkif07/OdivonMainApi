import { PRODUCT_MODULES, ProductModule } from './constants';

export const PERMISSION_ACTIONS = ['view', 'create', 'update', 'delete', 'export', 'approve', 'refund'] as const;
export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];

export type PermissionGroup = 'clinic' | 'finance' | 'stock' | 'definitions' | 'admin' | 'gym' | 'spa' | 'hair' | 'beauty' | 'apm' | 'rentacar' | 'drivingschool' | 'parking' | 'fgas' | 'machine-ce' | 'food-label' | 'product-safe' | 'fire-safe' | 'pay-fair' | 'cargo-docs' | 'kids' | 'cyber-ready' | 'diet';

export interface PermissionResourceDefinition {
  key: string;
  label: string;
  group: PermissionGroup;
  modules?: readonly ProductModule[];
}

export const PERMISSION_RESOURCES = [
  { key: 'customers', label: 'Müşteriler', group: 'clinic', modules: ['vet'] },
  { key: 'consentForms', label: 'Onam Formları', group: 'clinic', modules: ['vet'] },
  { key: 'crm', label: 'CRM & Bildirimler', group: 'clinic', modules: ['vet'] },
  { key: 'petHotel', label: 'Pet Otel & Pansiyon', group: 'clinic', modules: ['vet'] },
  { key: 'hotelRooms', label: 'Otel Odaları', group: 'clinic', modules: ['vet'] },
  { key: 'grooming', label: 'Pet Kuaför & Bakım', group: 'clinic', modules: ['vet'] },
  { key: 'patients', label: 'Hastalar', group: 'clinic', modules: ['vet'] },
  { key: 'appointments', label: 'Randevular', group: 'clinic', modules: ['vet'] },
  { key: 'examinations', label: 'Muayeneler', group: 'clinic', modules: ['vet'] },
  { key: 'vaccineSchedules', label: 'Aşı takvimi', group: 'clinic', modules: ['vet'] },
  { key: 'agenda', label: 'Ajanda', group: 'clinic', modules: ['vet'] },
  { key: 'staffSchedule', label: 'Vardiya & İzin', group: 'clinic', modules: ['vet'] },
  { key: 'surveys', label: 'Memnuniyet anketleri', group: 'clinic', modules: ['vet'] },
  { key: 'surgeries', label: 'Ameliyat kayıtları', group: 'clinic', modules: ['vet'] },
  { key: 'labDocuments', label: 'Lab dokümanları', group: 'clinic', modules: ['vet'] },
  { key: 'files', label: 'Dosyalar', group: 'clinic', modules: ['vet'] },
  { key: 'clinicParameters', label: 'Klinik parametreleri', group: 'admin', modules: ['vet'] },
  { key: 'sales', label: 'Satışlar / Alışlar', group: 'finance', modules: ['vet'] },
  { key: 'collections', label: 'Tahsilatlar / Ödemeler', group: 'finance', modules: ['vet'] },
  { key: 'cashMovements', label: 'Kasa hareketleri', group: 'finance', modules: ['vet'] },
  { key: 'cashSessions', label: 'Kasa açılış / kapanış', group: 'finance', modules: ['vet'] },
  { key: 'proformas', label: 'Proformalar', group: 'finance', modules: ['vet'] },
  { key: 'cheques', label: 'Çek / Senet', group: 'finance', modules: ['vet'] },
  { key: 'staffCommissions', label: 'Prim & komisyon', group: 'finance', modules: ['vet'] },
  { key: 'stockMovements', label: 'Stok hareketleri', group: 'stock', modules: ['vet'] },
  { key: 'demands', label: 'Stok talepleri', group: 'stock', modules: ['vet'] },
  { key: 'stockCounts', label: 'Stok sayımı', group: 'stock', modules: ['vet'] },
  { key: 'products', label: 'Ürünler / Hizmetler', group: 'definitions', modules: ['vet'] },
  { key: 'productCategories', label: 'Kategoriler', group: 'definitions', modules: ['vet'] },
  { key: 'units', label: 'Birimler', group: 'definitions', modules: ['vet'] },
  { key: 'taxes', label: 'KDV', group: 'definitions', modules: ['vet'] },
  { key: 'stores', label: 'Depolar', group: 'definitions', modules: ['vet'] },
  { key: 'suppliers', label: 'Tedarikçiler', group: 'definitions', modules: ['vet'] },
  { key: 'paymentMethods', label: 'Ödeme yöntemleri', group: 'definitions', modules: ['vet'] },
  { key: 'appointmentTypes', label: 'Randevu tipleri', group: 'definitions', modules: ['vet'] },
  { key: 'customerGroups', label: 'Müşteri grupları', group: 'definitions', modules: ['vet'] },
  { key: 'cashRegisters', label: 'Kasalar', group: 'definitions', modules: ['vet'] },
  { key: 'vaccines', label: 'Aşı protokolleri', group: 'definitions', modules: ['vet'] },
  { key: 'users', label: 'Kullanıcılar', group: 'admin' },
  { key: 'roles', label: 'Roller', group: 'admin' },
  { key: 'members', label: 'Üyeler', group: 'gym', modules: ['gym'] },
  { key: 'packages', label: 'Paketler', group: 'gym', modules: ['gym'] },
  { key: 'branches', label: 'Şubeler', group: 'gym', modules: ['gym'] },
  { key: 'staff', label: 'Personel', group: 'gym', modules: ['gym'] },
  { key: 'gymInfo', label: 'Salon bilgileri', group: 'gym', modules: ['gym'] },
  { key: 'classes', label: 'Grup dersleri', group: 'gym', modules: ['gym'] },
  { key: 'gymAppointments', label: 'PT randevuları', group: 'gym', modules: ['gym'] },
  { key: 'workouts', label: 'Antrenmanlar', group: 'gym', modules: ['gym'] },
  { key: 'measurements', label: 'Vücut ölçümleri', group: 'gym', modules: ['gym'] },
  { key: 'water', label: 'Su takibi', group: 'gym', modules: ['gym'] },
  { key: 'wallet', label: 'Cüzdan', group: 'gym', modules: ['gym'] },
  { key: 'receivables', label: 'Taksit / borç takibi', group: 'gym', modules: ['gym'] },
  { key: 'shop', label: 'Mağaza / POS', group: 'gym', modules: ['gym'] },
  { key: 'accounting', label: 'Muhasebe', group: 'gym', modules: ['gym'] },
  { key: 'accessControl', label: 'Turnike', group: 'gym', modules: ['gym'] },
  { key: 'campaigns', label: 'Kampanyalar', group: 'gym', modules: ['gym'] },
  { key: 'guestMembers', label: 'Misafir üyeler', group: 'gym', modules: ['gym'] },
  { key: 'disciplines', label: 'Branş ve ekipman', group: 'gym', modules: ['gym'] },
  { key: 'gymSuppliers', label: 'Tedarikçiler', group: 'gym', modules: ['gym'] },
  { key: 'memberDocuments', label: 'Üye evrakları', group: 'gym', modules: ['gym'] },
  { key: 'sms', label: 'SMS', group: 'gym', modules: ['gym'] },
  { key: 'eInvoice', label: 'E-fatura', group: 'gym', modules: ['gym'] },
  { key: 'saas', label: 'SaaS abonelik', group: 'gym', modules: ['gym'] },
  { key: 'gymAudit', label: 'İşlem kaydı', group: 'gym', modules: ['gym'] },
  { key: 'reminders', label: 'Hatırlatmalar', group: 'gym', modules: ['gym'] },
  { key: 'reports', label: 'Raporlar & Analitik', group: 'admin', modules: ['gym', 'vet'] },
  { key: 'spaCustomers', label: 'Müşteriler', group: 'spa', modules: ['spa'] },
  { key: 'spaAppointments', label: 'Randevular', group: 'spa', modules: ['spa'] },
  { key: 'spaCatalog', label: 'Hizmet / Oda / Ürün', group: 'spa', modules: ['spa'] },
  { key: 'spaStock', label: 'Stok hareketleri', group: 'spa', modules: ['spa'] },
  { key: 'spaStaff', label: 'Personel', group: 'spa', modules: ['spa'] },
  { key: 'spaLeaves', label: 'İzinler', group: 'spa', modules: ['spa'] },
  { key: 'spaTasks', label: 'Görevler', group: 'spa', modules: ['spa'] },
  { key: 'spaPackages', label: 'Paketler', group: 'spa', modules: ['spa'] },
  { key: 'spaSessions', label: 'Seanslar / POS', group: 'spa', modules: ['spa'] },
  { key: 'spaPayments', label: 'Ödemeler', group: 'spa', modules: ['spa'] },
  { key: 'spaExpenses', label: 'Giderler', group: 'spa', modules: ['spa'] },
  { key: 'spaCashRegister', label: 'Kasa', group: 'spa', modules: ['spa'] },
  { key: 'spaCommissions', label: 'Prim / Komisyon', group: 'spa', modules: ['spa'] },
  { key: 'spaSettings', label: 'İşletme ayarları', group: 'spa', modules: ['spa'] },
  { key: 'spaAudit', label: 'İşlem geçmişi', group: 'spa', modules: ['spa'] },
  { key: 'hairCustomers', label: 'Müşteriler', group: 'hair', modules: ['hair'] },
  { key: 'hairAppointments', label: 'Randevular', group: 'hair', modules: ['hair'] },
  { key: 'hairCatalog', label: 'Hizmet / Kategori', group: 'hair', modules: ['hair'] },
  { key: 'hairStock', label: 'Ürün / Stok', group: 'hair', modules: ['hair'] },
  { key: 'hairStaff', label: 'Personel', group: 'hair', modules: ['hair'] },
  { key: 'hairLeaves', label: 'İzinler', group: 'hair', modules: ['hair'] },
  { key: 'hairPackages', label: 'Paketler', group: 'hair', modules: ['hair'] },
  { key: 'hairSessions', label: 'Seanslar / POS', group: 'hair', modules: ['hair'] },
  { key: 'hairPayments', label: 'Ödemeler', group: 'hair', modules: ['hair'] },
  { key: 'hairExpenses', label: 'Giderler', group: 'hair', modules: ['hair'] },
  { key: 'hairCashRegister', label: 'Kasa', group: 'hair', modules: ['hair'] },
  { key: 'hairCommissions', label: 'Prim / Komisyon', group: 'hair', modules: ['hair'] },
  { key: 'hairFormulas', label: 'Saç formülleri', group: 'hair', modules: ['hair'] },
  { key: 'hairSettings', label: 'İşletme ayarları', group: 'hair', modules: ['hair'] },
  { key: 'hairReports', label: 'Raporlar', group: 'hair', modules: ['hair'] },
  { key: 'hairBranches', label: 'Şubeler', group: 'hair', modules: ['hair'] },
  { key: 'hairDashboard', label: 'Gösterge paneli', group: 'hair', modules: ['hair'] },
  { key: 'hairAudit', label: 'İşlem geçmişi', group: 'hair', modules: ['hair'] },
  { key: 'beautyDashboard', label: 'Beauty gösterge paneli', group: 'beauty', modules: ['beauty'] },
  { key: 'beautyBranches', label: 'Şubeler', group: 'beauty', modules: ['beauty'] },
  { key: 'beautyCustomers', label: 'Müşteriler', group: 'beauty', modules: ['beauty'] },
  { key: 'beautyHealth', label: 'Sağlık / cilt verisi', group: 'beauty', modules: ['beauty'] },
  { key: 'beautyAppointments', label: 'Randevular', group: 'beauty', modules: ['beauty'] },
  { key: 'beautySessions', label: 'Paket ve seanslar', group: 'beauty', modules: ['beauty'] },
  { key: 'beautyCatalog', label: 'Hizmet ve fiyatlar', group: 'beauty', modules: ['beauty'] },
  { key: 'beautyResources', label: 'Cihaz ve odalar', group: 'beauty', modules: ['beauty'] },
  { key: 'beautyStaff', label: 'Personel ve vardiya', group: 'beauty', modules: ['beauty'] },
  { key: 'beautyFinance', label: 'Kasa ve ödemeler', group: 'beauty', modules: ['beauty'] },
  { key: 'beautyInventory', label: 'Stok ve ürün', group: 'beauty', modules: ['beauty'] },
  { key: 'beautyCommissions', label: 'Komisyonlar', group: 'beauty', modules: ['beauty'] },
  { key: 'beautyCampaigns', label: 'Kampanya ve bildirimler', group: 'beauty', modules: ['beauty'] },
  { key: 'beautyReports', label: 'Raporlar', group: 'beauty', modules: ['beauty'] },
  { key: 'beautySettings', label: 'Beauty ayarları', group: 'beauty', modules: ['beauty'] },
  { key: 'beautyAudit', label: 'Beauty işlem geçmişi', group: 'beauty', modules: ['beauty'] },
  { key: 'apmDashboard', label: 'APM gösterge paneli', group: 'apm', modules: ['apm'] },
  { key: 'apmAppointments', label: 'APM randevuları', group: 'apm', modules: ['apm'] },
  { key: 'apmBranches', label: 'APM şubeleri', group: 'apm', modules: ['apm'] },
  { key: 'apmServices', label: 'APM hizmetleri', group: 'apm', modules: ['apm'] },
  { key: 'apmStaff', label: 'APM personeli', group: 'apm', modules: ['apm'] },
  { key: 'apmSettings', label: 'APM çalışma ayarları', group: 'apm', modules: ['apm'] },
  { key: 'rentDashboard', label: 'Rent A Car gösterge paneli', group: 'rentacar', modules: ['rentacar'] },
  { key: 'rentBranches', label: 'Şubeler', group: 'rentacar', modules: ['rentacar'] },
  { key: 'rentVehicles', label: 'Araçlar ve filo', group: 'rentacar', modules: ['rentacar'] },
  { key: 'rentMaintenance', label: 'Bakım ve hasar', group: 'rentacar', modules: ['rentacar'] },
  { key: 'rentCustomers', label: 'Müşteriler', group: 'rentacar', modules: ['rentacar'] },
  { key: 'rentReservations', label: 'Rezervasyonlar', group: 'rentacar', modules: ['rentacar'] },
  { key: 'rentRentals', label: 'Kiralamalar ve transferler', group: 'rentacar', modules: ['rentacar'] },
  { key: 'rentRates', label: 'Tarife ve fiyatlar', group: 'rentacar', modules: ['rentacar'] },
  { key: 'rentFinance', label: 'Finans ve ödemeler', group: 'rentacar', modules: ['rentacar'] },
  { key: 'rentCrm', label: 'CRM ve kampanyalar', group: 'rentacar', modules: ['rentacar'] },
  { key: 'rentReports', label: 'Raporlar', group: 'rentacar', modules: ['rentacar'] },
  { key: 'rentSettings', label: 'Rent A Car ayarları', group: 'rentacar', modules: ['rentacar'] },
  { key: 'drivingSchoolDashboard', label: 'Sürücü kursu gösterge paneli', group: 'drivingschool', modules: ['drivingschool'] },
  { key: 'drivingSchoolStudents', label: 'Kursiyerler', group: 'drivingschool', modules: ['drivingschool'] },
  { key: 'drivingSchoolInstructors', label: 'Eğitmenler', group: 'drivingschool', modules: ['drivingschool'] },
  { key: 'drivingSchoolVehicles', label: 'Eğitim araçları', group: 'drivingschool', modules: ['drivingschool'] },
  { key: 'drivingSchoolLessons', label: 'Ders ve randevu planı', group: 'drivingschool', modules: ['drivingschool'] },
  { key: 'drivingSchoolTerms', label: 'MEB dönemleri ve müfredat', group: 'drivingschool', modules: ['drivingschool'] },
  { key: 'drivingSchoolExams', label: 'Sınav takvimi ve harçlar', group: 'drivingschool', modules: ['drivingschool'] },
  { key: 'drivingSchoolFinance', label: 'Muhasebe, taksit ve kasa', group: 'drivingschool', modules: ['drivingschool'] },
  { key: 'drivingSchoolSettings', label: 'Kurum ayarları ve ekip', group: 'drivingschool', modules: ['drivingschool'] },
  { key: 'parkingDashboard', label: 'Otopark gösterge paneli', group: 'parking', modules: ['parking'] },
  { key: 'parkingFacilities', label: 'Tesis, bölge ve park yerleri', group: 'parking', modules: ['parking'] },
  { key: 'parkingSessions', label: 'Giriş ve çıkış işlemleri', group: 'parking', modules: ['parking'] },
  { key: 'parkingTariffs', label: 'Tarifeler', group: 'parking', modules: ['parking'] },
  { key: 'parkingPayments', label: 'Tahsilat ve iadeler', group: 'parking', modules: ['parking'] },
  { key: 'parkingCash', label: 'Kasa vardiyaları', group: 'parking', modules: ['parking'] },
  { key: 'parkingDevices', label: 'Bariyer ve edge agent', group: 'parking', modules: ['parking'] },
  { key: 'parkingAudit', label: 'Otopark işlem geçmişi', group: 'parking', modules: ['parking'] },
  { key: 'fgasRecords', label: 'F-Gas kayıtları', group: 'fgas', modules: ['fgas'] },
  { key: 'machineCeRecords', label: 'Makine CE kayıtları', group: 'machine-ce', modules: ['machine-ce'] },
  { key: 'foodLabelRecords', label: 'Gıda etiketi kayıtları', group: 'food-label', modules: ['food-label'] },
  { key: 'productSafeRecords', label: 'Ürün güvenliği kayıtları', group: 'product-safe', modules: ['product-safe'] },
  { key: 'fireSafeRecords', label: 'Yangın güvenliği kayıtları', group: 'fire-safe', modules: ['fire-safe'] },
  { key: 'payFairRecords', label: 'Ücret eşitliği kayıtları', group: 'pay-fair', modules: ['pay-fair'] },
  { key: 'cargoDocsRecords', label: 'Kargo belge kayıtları', group: 'cargo-docs', modules: ['cargo-docs'] },
  { key: 'kidsRecords', label: 'Çocuk ürünü kayıtları', group: 'kids', modules: ['kids'] },
  { key: 'cyberReadyRecords', label: 'Siber hazırlık kayıtları', group: 'cyber-ready', modules: ['cyber-ready'] },
  { key: 'dietClients', label: 'Danışanlar', group: 'diet', modules: ['diet'] },
  { key: 'dietClinical', label: 'Ölçüm, plan ve klinik veriler', group: 'diet', modules: ['diet'] },
  { key: 'dietSchedule', label: 'Görüşmeler ve randevular', group: 'diet', modules: ['diet'] },
  { key: 'dietMessages', label: 'Mesaj, görev ve talepler', group: 'diet', modules: ['diet'] },
  { key: 'dietReports', label: 'Raporlar ve klinik özeti', group: 'diet', modules: ['diet'] },
] as const satisfies readonly PermissionResourceDefinition[];

export type PermissionResource = (typeof PERMISSION_RESOURCES)[number]['key'];

export type PermissionMap = Partial<Record<PermissionResource, PermissionAction[]>>;

export const PERMISSION_GROUP_LABELS: Record<PermissionGroup, string> = {
  clinic: 'Klinik',
  finance: 'Finans',
  stock: 'Stok',
  definitions: 'Tanımlar',
  admin: 'Yönetim',
  gym: 'Salon',
  spa: 'Spa',
  hair: 'Kuaför',
  beauty: 'Güzellik Merkezi',
  apm: 'Randevu Yönetimi',
  rentacar: 'Rent A Car',
  drivingschool: 'Sürücü Kursu',
  parking: 'Otopark',
  fgas: 'F-Gas',
  'machine-ce': 'Makine CE',
  'food-label': 'Gıda Etiketi',
  'product-safe': 'Ürün Güvenliği',
  'fire-safe': 'Yangın Güvenliği',
  'pay-fair': 'Ücret Şeffaflığı',
  'cargo-docs': 'Kargo Belgeleri',
  kids: 'Çocuk Ürünleri',
  'cyber-ready': 'Siber Hazırlık',
  diet: 'Beslenme',
};

export function resourcesForModules(
  modules: readonly ProductModule[],
): (typeof PERMISSION_RESOURCES)[number][] {
  return PERMISSION_RESOURCES.filter((resource) => {
    const allowed = 'modules' in resource && resource.modules ? resource.modules : PRODUCT_MODULES;
    return modules.some((module) => (allowed as readonly ProductModule[]).includes(module));
  });
}

const RESOURCE_KEYS = new Set<string>(PERMISSION_RESOURCES.map((resource) => resource.key));
const ACTION_KEYS = new Set<string>(PERMISSION_ACTIONS);

export function isPermissionResource(value: string): value is PermissionResource {
  return RESOURCE_KEYS.has(value);
}

export function isPermissionAction(value: string): value is PermissionAction {
  return ACTION_KEYS.has(value);
}

export function fullPermissionMap(modules?: readonly ProductModule[]): PermissionMap {
  const resources = modules?.length ? resourcesForModules(modules) : PERMISSION_RESOURCES;
  return Object.fromEntries(
    resources.map((resource) => [resource.key, [...PERMISSION_ACTIONS]]),
  ) as PermissionMap;
}

/** Drops unknown keys, dedupes actions and adds `view` whenever any write action is granted. */
export function normalizePermissionMap(input: Record<string, unknown> | undefined | null): PermissionMap {
  const result: PermissionMap = {};
  if (!input) {
    return result;
  }
  for (const [resource, actions] of Object.entries(input)) {
    if (!isPermissionResource(resource) || !Array.isArray(actions)) {
      continue;
    }
    const granted = new Set(actions.filter((action): action is PermissionAction =>
      typeof action === 'string' && isPermissionAction(action),
    ));
    if (granted.size === 0) {
      continue;
    }
    granted.add('view');
    result[resource] = PERMISSION_ACTIONS.filter((action) => granted.has(action));
  }
  return result;
}

export function mergePermissionMaps(maps: PermissionMap[]): PermissionMap {
  const merged: Record<string, Set<PermissionAction>> = {};
  for (const map of maps) {
    for (const [resource, actions] of Object.entries(map)) {
      const set = (merged[resource] ??= new Set());
      for (const action of actions ?? []) {
        set.add(action);
      }
    }
  }
  return Object.fromEntries(
    Object.entries(merged).map(([resource, set]) => [
      resource,
      PERMISSION_ACTIONS.filter((action) => set.has(action)),
    ]),
  ) as PermissionMap;
}

export function hasPermission(
  permissions: PermissionMap | undefined,
  resource: PermissionResource,
  action: PermissionAction,
): boolean {
  return Boolean(permissions?.[resource]?.includes(action));
}
