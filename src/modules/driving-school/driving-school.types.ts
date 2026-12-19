export interface DrivingSchoolDocument {
  id: string;
  tenantId: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  deletedAt: string | null;
}

export type MebDocKey = 'idCard' | 'diploma' | 'healthReport' | 'biometricPhoto' | 'criminalRecord' | 'contract';

export const MEB_DOC_KEYS: readonly MebDocKey[] = [
  'idCard',
  'diploma',
  'healthReport',
  'biometricPhoto',
  'criminalRecord',
  'contract',
];

export interface DrivingSchoolDocFileMeta {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
  mediaUrl?: string | null;
}

export interface DrivingSchoolStoredDocument extends DrivingSchoolDocFileMeta {
  id: string;
  tenantId: string;
  studentId: string;
  docKey: MebDocKey;
  /** The file, unless it is in R2 (`mediaKey`); responses always carry it. */
  dataBase64: string;
  mediaKey?: string | null;
  uploadedBy: string;
}

export type DrivingSchoolQuestionCategory =
  | 'Trafik ve Çevre'
  | 'İlk Yardım'
  | 'Araç Tekniği (Motor)'
  | 'Trafik Adabı';

export type DrivingSchoolPracticeQuizMode = 'meb_50' | 'quick_15' | 'category' | 'wrong_review';

export interface DrivingSchoolPracticeQuestion extends DrivingSchoolDocument {
  category: DrivingSchoolQuestionCategory;
  prompt: string;
  imageUrl?: string | null;
  videoUrl?: string | null;
  options: [string, string, string, string];
  answerIndex: 0 | 1 | 2 | 3;
  explanation: string;
  scope: 'global' | 'tenant';
  active: boolean;
}

export interface DrivingSchoolPracticeAttempt {
  id: string;
  takenAt: string;
  score: number;
  correctCount: number;
  totalCount: number;
  passed: boolean;
  mode?: DrivingSchoolPracticeQuizMode;
  durationSeconds?: number;
  wrongQuestionIds?: string[];
  categoryBreakdown?: Record<string, { correct: number; total: number }>;
}

export interface DrivingSchoolStudent extends DrivingSchoolDocument {
  fullName: string;
  email: string;
  phone: string;
  licenseClass: string;
  status: 'active' | 'graduated' | 'frozen' | 'cancelled';
  documentCount: number;
  tcNo?: string;
  termId?: string;
  transmission?: 'manual' | 'auto';
  bloodGroup?: string;
  docs?: Partial<Record<MebDocKey, boolean>>;
  docFiles?: Partial<Record<MebDocKey, DrivingSchoolDocFileMeta>>;
  practiceScores?: DrivingSchoolPracticeAttempt[];
  theoryCompletedHours?: number;
  practicalCompletedHours?: number;
  eExamAttempts?: number;
  eExamPassed?: boolean;
  drivingExamAttempts?: number;
  drivingExamPassed?: boolean;
  contractAmount?: number;
  notes?: string;
}

export interface DrivingSchoolInstructor extends DrivingSchoolDocument {
  fullName: string;
  email: string;
  phone: string;
  certificateNumber: string;
  licenseClasses: string[];
  status: 'active' | 'leave' | 'inactive';
  hourlyRate?: number;
  maxWeeklyHours?: number;
  specialization?: 'direksiyon' | 'teorik' | 'ikisi';
}

export interface DrivingSchoolVehicle extends DrivingSchoolDocument {
  plate: string;
  brand: string;
  model: string;
  year: number;
  licenseClass: string;
  status: 'available' | 'lesson' | 'maintenance' | 'inactive';
  inspectionDate: string;
  insuranceDate: string;
  transmission?: 'manual' | 'auto';
  fuelType?: 'benzin' | 'dizel' | 'lpg' | 'elektrik' | 'hibrit';
  dualPedalApproved?: boolean;
  kaskoDate?: string;
  odometerKm?: number;
  lastMaintenanceDate?: string;
}

export type DrivingSchoolLessonType = 'traffic' | 'simulator' | 'track';

export interface DrivingSchoolLesson extends DrivingSchoolDocument {
  studentId: string;
  studentName: string;
  instructorId: string;
  instructorName: string;
  vehicleId: string;
  vehiclePlate: string;
  startsAt: string;
  endsAt: string;
  status: 'scheduled' | 'completed' | 'cancelled' | 'postponed';
  lessonType?: DrivingSchoolLessonType;
  studentSignatureDataUrl?: string;
  completedAt?: string;
  notes: string;
}

export interface DrivingSchoolTerm extends DrivingSchoolDocument {
  code: string;
  name: string;
  startDate: string;
  endDate: string;
  quota: number;
  enrolledCount: number;
  theoryCompletedHours: number;
  status: 'open' | 'active' | 'completed';
  mebbisSubmitted: boolean;
  notes: string;
}

export type DrivingSchoolExamType = 'e-exam' | 'driving';
export type DrivingSchoolExamOutcome = 'pending' | 'passed' | 'failed' | 'absent';

export interface DrivingSchoolExamCandidate {
  id: string;
  studentId: string;
  studentName: string;
  licenseClass: string;
  attemptNumber: number;
  feeAmount: number;
  feePaid: boolean;
  outcome: DrivingSchoolExamOutcome;
  score?: number;
}

export interface DrivingSchoolExam extends DrivingSchoolDocument {
  type: DrivingSchoolExamType;
  title: string;
  examDate: string;
  location: string;
  feeAmount: number;
  instructorName: string;
  vehiclePlate: string;
  candidates: DrivingSchoolExamCandidate[];
}

export type DrivingSchoolPaymentMethod = 'cash' | 'card' | 'transfer' | 'paytr';
export type DrivingSchoolNoteStatus = 'portfolio' | 'bank' | 'collected' | 'protest' | 'lawyer';

export interface DrivingSchoolInstallment {
  id: string;
  installmentNo: number;
  dueDate: string;
  amount: number;
  status: 'pending' | 'paid' | 'overdue';
  paidAt?: string;
  method?: DrivingSchoolPaymentMethod;
  noteNo?: string;
  noteStatus?: DrivingSchoolNoteStatus;
  invoiceStatus?: 'pending' | 'issued';
  invoiceNo?: string;
  vatRate?: number;
}

export interface DrivingSchoolAccount extends DrivingSchoolDocument {
  studentId: string;
  studentName: string;
  licenseClass: string;
  totalAmount: number;
  downPayment: number;
  debtorTcNo?: string;
  debtorAddress?: string;
  guarantorName?: string;
  guarantorTcNo?: string;
  guarantorPhone?: string;
  guarantorAddress?: string;
  installments: DrivingSchoolInstallment[];
}

export type DrivingSchoolVehicleExpenseType = 'fuel' | 'maintenance' | 'insurance' | 'inspection' | 'other';

export interface DrivingSchoolVehicleExpense extends DrivingSchoolDocument {
  vehicleId: string;
  vehiclePlate: string;
  type: DrivingSchoolVehicleExpenseType;
  amount: number;
  liters?: number;
  odometerKm?: number;
  date: string;
  notes: string;
}

export type DrivingSchoolLeadStatus = 'new' | 'contacted' | 'followup' | 'converted' | 'lost';

export interface DrivingSchoolLead extends DrivingSchoolDocument {
  fullName: string;
  phone: string;
  email: string;
  licenseClass: string;
  transmission: 'manual' | 'auto';
  preferredTerm: string;
  source: string;
  status: DrivingSchoolLeadStatus;
  notes: string;
  convertedStudentId?: string;
}

export interface DrivingSchoolTransaction extends DrivingSchoolDocument {
  type: 'income' | 'expense';
  category: string;
  description: string;
  amount: number;
  method: DrivingSchoolPaymentMethod;
  date: string;
  studentName?: string;
}

export interface DrivingSchoolStaffMember {
  id: string;
  fullName: string;
  email: string;
  role: 'owner' | 'director' | 'secretary' | 'instructor' | 'accountant';
  active: boolean;
}

export interface DrivingSchoolSettings {
  schoolName: string;
  mebInstitutionCode: string;
  city: string;
  district: string;
  phone: string;
  email: string;
  address: string;
  lessonDurationMinutes: number;
  defaultEExamFee: number;
  defaultDrivingExamFee: number;
  defaultRetakeTrainingFee: number;
  defaultCourseFeeB: number;
  staff: DrivingSchoolStaffMember[];
  autoRemindersEnabled?: boolean;
  autoReminderChannels?: ('email' | 'sms')[];
  smsProvider?: 'none' | 'netgsm' | 'iletimerkezi';
  smsHeader?: string;
  // Enterprise V2: e-Fatura / e-Arşiv
  eInvoiceProvider?: 'none' | 'gib_portal' | 'uyumsoft' | 'parasut' | 'bizimhesap';
  eInvoiceTaxOffice?: string;
  eInvoiceTaxNumber?: string;
  eInvoiceSeries?: string;
  eInvoiceCounter?: number;
  eInvoiceApiUser?: string;
  eInvoiceApiKey?: string;
  // Enterprise V2: Kursiyer Online Taksit Ödeme (Kurum Sanal POS)
  onlinePaymentEnabled?: boolean;
  onlinePaymentProvider?: 'none' | 'paytr';
  onlinePaymentMerchantId?: string;
  onlinePaymentMerchantKey?: string;
  onlinePaymentMerchantSalt?: string;
  onlinePaymentTestMode?: boolean;
  // Enterprise V2: Resmî WhatsApp Business Cloud API (WABA)
  whatsappProvider?: 'link_only' | 'meta_cloud';
  whatsappPhoneNumberId?: string;
  whatsappAccessToken?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface DrivingSchoolDemoRequest {
  id: string;
  schoolName: string;
  contactName: string;
  email: string;
  phone: string;
  note: string;
  lang: string;
  createdAt: string;
  emailSent: boolean;
}

export type DrivingSchoolReminderCategory = 'lesson' | 'installment' | 'exam' | 'missing_docs' | 'vehicle_due';
export type DrivingSchoolReminderChannel = 'email' | 'whatsapp' | 'sms';

export interface DrivingSchoolReminderCandidate {
  id: string;
  category: DrivingSchoolReminderCategory;
  priority: 'high' | 'medium';
  title: string;
  dueLabel: string;
  recipientName: string;
  recipientEmail: string;
  recipientPhone: string;
  whatsappPhone: string;
  subject: string;
  message: string;
  targetId: string;
}

export interface DrivingSchoolReminderRecord {
  id: string;
  tenantId: string;
  channel: DrivingSchoolReminderChannel;
  category: DrivingSchoolReminderCategory;
  recipientName: string;
  recipientEmail: string;
  recipientPhone: string;
  subject: string;
  message: string;
  targetId: string;
  status: 'sent' | 'logged' | 'failed';
  sentAt: string;
  sentBy: string;
}

export type DrivingSchoolTheorySubjectKey = 'traffic' | 'firstAid' | 'engine' | 'etiquette';

export interface DrivingSchoolTheorySession extends DrivingSchoolDocument {
  termId: string;
  subject: DrivingSchoolTheorySubjectKey;
  title: string;
  instructorName: string;
  classroom: string;
  date: string;
  startTime: string;
  hours: number;
  attendeeIds: string[];
  notes: string;
}

export type DrivingSchoolManeuverKey =
  | 'parallelPark'
  | 'lPark'
  | 'reverse25m'
  | 'hillStart'
  | 'emergencyBrake'
  | 'laneAndMirror'
  | 'junctionAndSignal'
  | 'speedAndDistance';

export type DrivingSchoolManeuverRating = 'pass' | 'warn' | 'red';

export interface DrivingSchoolDrivingEvaluation extends DrivingSchoolDocument {
  studentId: string;
  studentName: string;
  licenseClass: string;
  instructorName: string;
  vehiclePlate: string;
  date: string;
  lessonNo: number;
  ratings: Record<DrivingSchoolManeuverKey, DrivingSchoolManeuverRating>;
  examReady: boolean;
  notes: string;
}

export interface DrivingSchoolBranch extends DrivingSchoolDocument {
  name: string;
  city: string;
  district?: string;
  mebCode?: string;
  phone?: string;
  isMain?: boolean;
}
