import { randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { deleteMedia, getBase64, mediaBucket, mediaKey, putBase64 } from '../../shared/media/media-store';
import { DocumentReference, Transaction } from 'firebase-admin/firestore';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { createBaseFields, omitUndefined, touchBaseFields } from '../../shared/firestore/base-document';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { tenantCollectionPath } from '../../shared/firebase/firestore-path';
import { PaginatedResult } from '../../shared/http/paginated.result';
import { MailService } from '../../shared/mail/mail.service';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { DrivingSchoolMediaService } from './driving-school-media.service';
import { DrivingSchoolSmsService } from './driving-school-sms.service';
import {
  AddAccountInstallmentDto,
  AddExamCandidateDto,
  BulkImportStudentsDto,
  CreateAccountDto,
  CreateBranchDto,
  CreateDemoRequestDto,
  CreateDrivingEvaluationDto,
  CreateExamDto,
  CreateInstructorDto,
  CreateLeadDto,
  CreateLessonDto,
  CreatePracticeQuestionDto,
  CreateStudentDto,
  CreateTermDto,
  CreateTheorySessionDto,
  CreateTransactionDto,
  CreateVehicleDto,
  CreateVehicleExpenseDto,
  IssueInstallmentInvoiceDto,
  ListDrivingSchoolQueryDto,
  ListPracticeQuestionsQueryDto,
  PublicPreRegisterDto,
  SendReminderDto,
  UpdateBranchDto,
  UpdateDrivingEvaluationDto,
  UpdateExamCandidateDto,
  UpdateExamDto,
  UpdateInstallmentMetaDto,
  UpdateInstructorDto,
  UpdateLeadDto,
  UpdateLessonDto,
  UpdatePracticeQuestionDto,
  UpdateSchoolSettingsDto,
  UpdateStudentDto,
  UpdateTermDto,
  UpdateTheorySessionDto,
  UpdateVehicleDto,
  UploadStudentDocDto,
} from './driving-school.dto';
import {
  DrivingSchoolAccount,
  DrivingSchoolBranch,
  DrivingSchoolDemoRequest,
  DrivingSchoolDocFileMeta,
  DrivingSchoolDocument,
  DrivingSchoolDrivingEvaluation,
  DrivingSchoolExam,
  DrivingSchoolExamCandidate,
  DrivingSchoolInstallment,
  DrivingSchoolInstructor,
  DrivingSchoolLead,
  DrivingSchoolLesson,
  DrivingSchoolPaymentMethod,
  DrivingSchoolPracticeQuestion,
  DrivingSchoolReminderCandidate,
  DrivingSchoolReminderCategory,
  DrivingSchoolReminderRecord,
  DrivingSchoolSettings,
  DrivingSchoolStoredDocument,
  DrivingSchoolStudent,
  DrivingSchoolTerm,
  DrivingSchoolTheorySession,
  DrivingSchoolTransaction,
  DrivingSchoolVehicle,
  DrivingSchoolVehicleExpense,
  MEB_DOC_KEYS,
  MebDocKey,
} from './driving-school.types';
import { writeAuditLog } from '../../shared/audit/audit-log-store';

export const DS_GLOBAL_PRACTICE_QUESTIONS = 'drivingSchoolGlobalQuestions';

type SchoolCollection =
  | 'drivingSchoolStudents'
  | 'drivingSchoolInstructors'
  | 'drivingSchoolVehicles'
  | 'drivingSchoolVehicleExpenses'
  | 'drivingSchoolLessons'
  | 'drivingSchoolTerms'
  | 'drivingSchoolExams'
  | 'drivingSchoolAccounts'
  | 'drivingSchoolTransactions'
  | 'drivingSchoolLeads'
  | 'drivingSchoolSettings'
  | 'drivingSchoolStudentDocs'
  | 'drivingSchoolReminders'
  | 'drivingSchoolPracticeQuestions'
  | 'drivingSchoolTheorySessions'
  | 'drivingSchoolDrivingEvaluations'
  | 'drivingSchoolBranches'
  | 'drivingSchoolAuditLogs';

const MAX_FIRESTORE_DOC_BYTES = 700 * 1024;
const MAX_R2_DOC_BYTES = 10 * 1024 * 1024;
const REMINDER_CATEGORY_LABELS: Record<DrivingSchoolReminderCategory, string> = {
  lesson: 'Direksiyon Dersi Hatırlatması',
  installment: 'Ödeme / Taksit Hatırlatması',
  exam: 'MEB Sınav Hatırlatması',
  missing_docs: 'MEB Eksik Evrak Bildirimi',
  vehicle_due: 'Araç Muayene / Sigorta Uyarısı',
};

@Injectable()
export class DrivingSchoolService {
  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenant: TenantContext,
    @Optional() private readonly mail?: MailService,
    @Optional() private readonly media?: DrivingSchoolMediaService,
    @Optional() private readonly sms?: DrivingSchoolSmsService,
  ) {}

  me() {
    const current = this.tenant.getStore();
    return {
      userId: current.userId,
      tenantId: current.tenantId,
      email: current.email,
      displayName: current.displayName,
      emailVerified: current.emailVerified !== false,
      modules: current.modules,
      permissions: current.permissions ?? {},
    };
  }

  async dashboard() {
    const [students, instructors, vehicles, lessons] = await Promise.all([
      this.list<DrivingSchoolStudent>('drivingSchoolStudents', { limit: 100 }),
      this.list<DrivingSchoolInstructor>('drivingSchoolInstructors', { limit: 100 }),
      this.list<DrivingSchoolVehicle>('drivingSchoolVehicles', { limit: 100 }),
      this.list<DrivingSchoolLesson>('drivingSchoolLessons', { limit: 100 }),
    ]);
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    return {
      activeStudents: students.items.filter((x) => x.status === 'active').length,
      activeInstructors: instructors.items.filter((x) => x.status === 'active').length,
      availableVehicles: vehicles.items.filter((x) => x.status === 'available').length,
      todayLessons: lessons.items.filter((x) => x.startsAt.startsWith(today) && x.status === 'scheduled').length,
      upcomingLessons: lessons.items
        .filter((x) => x.status === 'scheduled' && Date.parse(x.startsAt) >= now.getTime())
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
        .slice(0, 6),
    };
  }

  students(query: ListDrivingSchoolQueryDto) {
    return this.list<DrivingSchoolStudent>('drivingSchoolStudents', query);
  }
  instructors(query: ListDrivingSchoolQueryDto) {
    return this.list<DrivingSchoolInstructor>('drivingSchoolInstructors', query);
  }
  vehicles(query: ListDrivingSchoolQueryDto) {
    return this.list<DrivingSchoolVehicle>('drivingSchoolVehicles', query);
  }
  createStudent(dto: CreateStudentDto) {
    const docCount = dto.docs ? Object.values(dto.docs).filter(Boolean).length : (dto.documentCount ?? 0);
    return this.create<DrivingSchoolStudent>('drivingSchoolStudents', {
      ...dto,
      status: dto.status ?? 'active',
      documentCount: docCount,
    });
  }
  updateStudent(id: string, dto: UpdateStudentDto) {
    const docCount = dto.docs ? Object.values(dto.docs).filter(Boolean).length : dto.documentCount;
    return this.update<DrivingSchoolStudent>('drivingSchoolStudents', id, {
      ...dto,
      ...(docCount !== undefined ? { documentCount: docCount } : {}),
    });
  }
  createInstructor(dto: CreateInstructorDto) {
    return this.create<DrivingSchoolInstructor>('drivingSchoolInstructors', {
      ...dto,
      email: dto.email ?? '',
      phone: dto.phone ?? '',
      status: dto.status ?? 'active',
    });
  }
  updateInstructor(id: string, dto: UpdateInstructorDto) {
    return this.update<DrivingSchoolInstructor>('drivingSchoolInstructors', id, dto);
  }
  createVehicle(dto: CreateVehicleDto) {
    return this.create<DrivingSchoolVehicle>('drivingSchoolVehicles', {
      ...dto,
      plate: normalizePlate(dto.plate),
      status: dto.status ?? 'available',
      inspectionDate: dto.inspectionDate ?? '',
      insuranceDate: dto.insuranceDate ?? '',
    });
  }
  updateVehicle(id: string, dto: UpdateVehicleDto) {
    return this.update<DrivingSchoolVehicle>('drivingSchoolVehicles', id, {
      ...dto,
      ...(dto.plate ? { plate: normalizePlate(dto.plate) } : {}),
    });
  }

  async schedule(from: string, to: string) {
    if (Date.parse(to) < Date.parse(from)) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'Bitiş tarihi başlangıçtan önce olamaz.');
    }
    const result = await this.list<DrivingSchoolLesson>('drivingSchoolLessons', { limit: 100 });
    return result.items.filter((x) => x.startsAt <= to && x.endsAt >= from).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  }

  async createLesson(dto: CreateLessonDto) {
    assertDateRange(dto.startsAt, dto.endsAt);
    const ref = this.collection('drivingSchoolLessons').doc();
    return this.firebase.db.runTransaction(async (tx) => {
      const linked = await this.readLessonLinks(tx, dto.studentId, dto.instructorId, dto.vehicleId);
      await this.assertNoConflict(tx, { ...dto, id: ref.id });
      const item = {
        ...createBaseFields(ref.id, this.tenant.getUserId()),
        id: ref.id,
        tenantId: this.tenant.getTenantId(),
        ...dto,
        ...linked,
        lessonType: dto.lessonType ?? 'traffic',
        status: 'scheduled',
        notes: dto.notes ?? '',
      } as DrivingSchoolLesson;
      tx.create(ref, item);
      return item;
    });
  }

  async updateLesson(id: string, dto: UpdateLessonDto) {
    return this.firebase.db.runTransaction(async (tx) => {
      const ref = this.ref('drivingSchoolLessons', id);
      const snap = await tx.get(ref);
      const current = snap.data() as DrivingSchoolLesson | undefined;
      if (!current || current.deletedAt) throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Ders bulunamadı.');
      const next = { ...current, ...omitUndefined(dto) };
      assertDateRange(next.startsAt, next.endsAt);
      const linked = await this.readLessonLinks(tx, next.studentId, next.instructorId, next.vehicleId);
      await this.assertNoConflict(tx, { ...next, id });
      const patch = { ...omitUndefined(dto), ...linked, ...touchBaseFields(this.tenant.getUserId()) };
      tx.update(ref, patch);
      return { ...current, ...patch };
    });
  }

  setLessonStatus(id: string, status: DrivingSchoolLesson['status'], studentSignatureDataUrl?: string) {
    const cleanSig =
      studentSignatureDataUrl && studentSignatureDataUrl.startsWith('data:image/png;base64,') && studentSignatureDataUrl.length < 180_000
        ? studentSignatureDataUrl
        : undefined;
    return this.update<DrivingSchoolLesson>('drivingSchoolLessons', id, {
      status,
      ...(status === 'completed' ? { completedAt: new Date().toISOString() } : {}),
      ...(cleanSig ? { studentSignatureDataUrl: cleanSig } : {}),
    });
  }

  // --- MEB Terms ---
  terms(query: ListDrivingSchoolQueryDto) {
    return this.list<DrivingSchoolTerm>('drivingSchoolTerms', query);
  }
  createTerm(dto: CreateTermDto) {
    return this.create<DrivingSchoolTerm>('drivingSchoolTerms', {
      ...dto,
      enrolledCount: dto.enrolledCount ?? 0,
      theoryCompletedHours: dto.theoryCompletedHours ?? 0,
      status: dto.status ?? 'open',
      mebbisSubmitted: dto.mebbisSubmitted ?? false,
      notes: dto.notes ?? '',
    });
  }
  updateTerm(id: string, dto: UpdateTermDto) {
    return this.update<DrivingSchoolTerm>('drivingSchoolTerms', id, dto);
  }

  // --- MEB Exams & Candidates ---
  exams(query: ListDrivingSchoolQueryDto) {
    return this.list<DrivingSchoolExam>('drivingSchoolExams', query);
  }
  createExam(dto: CreateExamDto) {
    return this.create<DrivingSchoolExam>('drivingSchoolExams', {
      ...dto,
      location: dto.location ?? '',
      instructorName: dto.instructorName ?? '',
      vehiclePlate: dto.vehiclePlate ?? '',
      candidates: [],
    });
  }
  updateExam(id: string, dto: UpdateExamDto) {
    return this.update<DrivingSchoolExam>('drivingSchoolExams', id, dto);
  }
  async addExamCandidate(examId: string, dto: AddExamCandidateDto) {
    const exam = await this.get<DrivingSchoolExam>('drivingSchoolExams', examId);
    const candidate: DrivingSchoolExamCandidate = {
      id: randomUUID(),
      studentId: dto.studentId ?? '',
      studentName: dto.studentName,
      licenseClass: dto.licenseClass,
      attemptNumber: dto.attemptNumber,
      feeAmount: dto.feeAmount,
      feePaid: dto.feePaid ?? false,
      outcome: dto.outcome ?? 'pending',
      ...(dto.score !== undefined ? { score: dto.score } : {}),
    };
    const updated = await this.update<DrivingSchoolExam>('drivingSchoolExams', examId, {
      candidates: [...(exam.candidates ?? []), candidate],
    });
    if (candidate.feePaid && candidate.feeAmount > 0) {
      await this.createTransaction({
        type: 'income',
        category: exam.type === 'e-exam' ? 'e-Sınav Harcı' : 'Direksiyon Sınav Harcı',
        description: `${candidate.studentName} — ${exam.title} (${candidate.attemptNumber}. hak)`,
        amount: candidate.feeAmount,
        method: 'cash',
        date: new Date().toISOString().slice(0, 10),
        studentName: candidate.studentName,
      });
    }
    return updated;
  }
  async updateExamCandidate(examId: string, candidateId: string, dto: UpdateExamCandidateDto) {
    const exam = await this.get<DrivingSchoolExam>('drivingSchoolExams', examId);
    const prev = (exam.candidates ?? []).find((c) => c.id === candidateId);
    if (!prev) throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Sınav adayı bulunamadı.');
    const nextCandidates = exam.candidates.map((c) => (c.id === candidateId ? { ...c, ...omitUndefined(dto) } : c));
    const updated = await this.update<DrivingSchoolExam>('drivingSchoolExams', examId, { candidates: nextCandidates });
    if (!prev.feePaid && dto.feePaid === true && prev.feeAmount > 0) {
      await this.createTransaction({
        type: 'income',
        category: exam.type === 'e-exam' ? 'e-Sınav Harcı' : 'Direksiyon Sınav Harcı',
        description: `${prev.studentName} — ${exam.title}`,
        amount: prev.feeAmount,
        method: 'cash',
        date: new Date().toISOString().slice(0, 10),
        studentName: prev.studentName,
      });
    }
    return updated;
  }
  async removeExamCandidate(examId: string, candidateId: string) {
    const exam = await this.get<DrivingSchoolExam>('drivingSchoolExams', examId);
    return this.update<DrivingSchoolExam>('drivingSchoolExams', examId, {
      candidates: (exam.candidates ?? []).filter((c) => c.id !== candidateId),
    });
  }

  // --- Finance: Student Accounts, Installments & Cash Ledger ---
  accounts(query: ListDrivingSchoolQueryDto) {
    return this.list<DrivingSchoolAccount>('drivingSchoolAccounts', query);
  }
  async createAccount(dto: CreateAccountDto) {
    const remaining = Math.max(0, dto.totalAmount - dto.downPayment);
    const count = Math.max(1, Math.min(18, dto.installmentCount));
    const baseAmount = remaining > 0 ? Math.floor(remaining / count) : 0;
    const remainder = remaining > 0 ? remaining - baseAmount * count : 0;
    const baseDate = new Date(dto.firstDueDate || new Date().toISOString().slice(0, 10));

    const yearPrefix = new Date().getFullYear();
    const seriesCode = Math.floor(1000 + Math.random() * 9000);
    const installments: DrivingSchoolInstallment[] =
      remaining > 0
        ? Array.from({ length: count }, (_, idx) => {
            const due = new Date(baseDate.getFullYear(), baseDate.getMonth() + idx, baseDate.getDate());
            const dueDate = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
            return {
              id: randomUUID(),
              installmentNo: idx + 1,
              dueDate,
              amount: idx === count - 1 ? baseAmount + remainder : baseAmount,
              status: 'pending',
              noteNo: `SNT-${yearPrefix}-${seriesCode}-${String(idx + 1).padStart(2, '0')}`,
              noteStatus: 'portfolio',
              invoiceStatus: 'pending',
              vatRate: 10,
            };
          })
        : [];

    const account = await this.create<DrivingSchoolAccount>('drivingSchoolAccounts', {
      studentId: dto.studentId ?? '',
      studentName: dto.studentName,
      licenseClass: dto.licenseClass,
      totalAmount: dto.totalAmount,
      downPayment: dto.downPayment,
      ...(dto.debtorTcNo ? { debtorTcNo: dto.debtorTcNo } : {}),
      ...(dto.debtorAddress ? { debtorAddress: dto.debtorAddress } : {}),
      ...(dto.guarantorName ? { guarantorName: dto.guarantorName } : {}),
      ...(dto.guarantorTcNo ? { guarantorTcNo: dto.guarantorTcNo } : {}),
      ...(dto.guarantorPhone ? { guarantorPhone: dto.guarantorPhone } : {}),
      ...(dto.guarantorAddress ? { guarantorAddress: dto.guarantorAddress } : {}),
      installments,
    });

    if (dto.downPayment > 0) {
      await this.createTransaction({
        type: 'income',
        category: 'Kurs Peşinatı',
        description: `${dto.studentName} (${dto.licenseClass}) kayıt peşinatı`,
        amount: dto.downPayment,
        method: dto.downPaymentMethod ?? 'cash',
        date: new Date().toISOString().slice(0, 10),
        studentName: dto.studentName,
      });
    }
    return account;
  }

  async payInstallment(accountId: string, installmentId: string, method: DrivingSchoolPaymentMethod) {
    const account = await this.get<DrivingSchoolAccount>('drivingSchoolAccounts', accountId);
    const target = (account.installments ?? []).find((i) => i.id === installmentId);
    if (!target) throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Taksit bulunamadı.');
    if (target.status === 'paid') return account;

    const paidAt = new Date().toISOString().slice(0, 10);
    const updatedInstallments = account.installments.map((i) =>
      i.id === installmentId ? { ...i, status: 'paid' as const, paidAt, method, noteStatus: 'collected' as const } : i,
    );
    const updated = await this.update<DrivingSchoolAccount>('drivingSchoolAccounts', accountId, {
      installments: updatedInstallments,
    });

    await this.createTransaction({
      type: 'income',
      category: 'Kurs Taksiti',
      description: `${account.studentName} — ${target.installmentNo}. Taksit tahsilatı`,
      amount: target.amount,
      method,
      date: paidAt,
      studentName: account.studentName,
    });

    return updated;
  }

  async updateInstallmentMeta(accountId: string, installmentId: string, dto: UpdateInstallmentMetaDto) {
    const account = await this.get<DrivingSchoolAccount>('drivingSchoolAccounts', accountId);
    const exists = (account.installments ?? []).some((i) => i.id === installmentId);
    if (!exists) throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Taksit / senet bulunamadı.');
    const next = account.installments.map((i) => (i.id === installmentId ? { ...i, ...omitUndefined(dto) } : i));
    return this.update<DrivingSchoolAccount>('drivingSchoolAccounts', accountId, { installments: next });
  }

  async addAccountInstallment(accountId: string, dto: AddAccountInstallmentDto): Promise<DrivingSchoolAccount> {
    const account = await this.get<DrivingSchoolAccount>('drivingSchoolAccounts', accountId);
    const existing = account.installments ?? [];
    const nextNo = existing.reduce((max, item) => Math.max(max, item.installmentNo ?? 0), 0) + 1;
    const newItem: DrivingSchoolInstallment = {
      id: randomUUID(),
      installmentNo: nextNo,
      dueDate: dto.dueDate,
      amount: Math.round(dto.amount),
      status: 'pending',
      noteStatus: 'portfolio',
      invoiceStatus: 'pending',
      vatRate: dto.vatRate ?? 10,
      ...(dto.noteNo?.trim() ? { noteNo: dto.noteNo.trim() } : {}),
    };
    return this.update<DrivingSchoolAccount>('drivingSchoolAccounts', accountId, {
      totalAmount: Math.round((account.totalAmount ?? 0) + newItem.amount),
      installments: [...existing, newItem],
    });
  }

  async issueInstallmentInvoice(accountId: string, installmentId: string, dto: IssueInstallmentInvoiceDto) {
    const account = await this.get<DrivingSchoolAccount>('drivingSchoolAccounts', accountId);
    const target = (account.installments ?? []).find((i) => i.id === installmentId);
    if (!target) throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Taksit bulunamadı.');

    const settings = await this.getSettings();
    const series = (settings.eInvoiceSeries || 'ODV').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3) || 'ODV';
    const year = new Date().getFullYear();
    const nextCounter = (settings.eInvoiceCounter ?? 0) + 1;
    const invoiceNo = target.invoiceNo?.trim() || `${series}${year}${String(nextCounter).padStart(9, '0')}`;
    const vatRate = dto.vatRate ?? target.vatRate ?? 10;
    const issueDate = new Date().toISOString().slice(0, 10);

    const updatedInstallments = account.installments.map((i) =>
      i.id === installmentId ? { ...i, invoiceStatus: 'issued' as const, invoiceNo, vatRate } : i,
    );
    const updatedAccount = await this.update<DrivingSchoolAccount>('drivingSchoolAccounts', accountId, {
      installments: updatedInstallments,
    });
    if (!target.invoiceNo) {
      await this.ref('drivingSchoolSettings', 'default').set(
        { eInvoiceCounter: nextCounter, updatedAt: new Date().toISOString() },
        { merge: true },
      );
    }

    const total = target.amount;
    const netAmount = +(total / (1 + vatRate / 100)).toFixed(2);
    const vatAmount = +(total - netAmount).toFixed(2);
    const desc = dto.description?.trim() || `MTSK Sürücü Kursu Eğitim Hizmeti (${account.licenseClass} Sınıfı - ${target.installmentNo}. Taksit)`;
    const ublXml = buildGibUblTrXml({
      invoiceNo,
      issueDate,
      sellerName: settings.schoolName || 'Odivon Sürücü Kursu',
      sellerTaxOffice: settings.eInvoiceTaxOffice || '',
      sellerTaxNumber: settings.eInvoiceTaxNumber || '1111111111',
      sellerCity: settings.city || 'İstanbul',
      sellerDistrict: settings.district || '',
      sellerAddress: settings.address || '',
      buyerName: account.studentName,
      buyerTcNo: account.debtorTcNo || '11111111111',
      buyerAddress: account.debtorAddress || settings.city || 'Türkiye',
      lineDescription: desc,
      netAmount,
      vatRate,
      vatAmount,
      totalAmount: total,
    });

    await this.audit('DRIVING_SCHOOL_INVOICE_ISSUED', 'drivingSchoolAccounts', `${accountId}:${installmentId}:${invoiceNo}`);
    return {
      account: updatedAccount,
      invoiceNo,
      provider: settings.eInvoiceProvider ?? 'gib_portal',
      issueDate,
      vatRate,
      netAmount,
      vatAmount,
      totalAmount: total,
      ublXml,
    };
  }

  transactions(query: ListDrivingSchoolQueryDto) {
    return this.list<DrivingSchoolTransaction>('drivingSchoolTransactions', query);
  }
  createTransaction(dto: CreateTransactionDto) {
    return this.create<DrivingSchoolTransaction>('drivingSchoolTransactions', { ...dto });
  }

  // --- School Settings ---
  async getSettings(): Promise<DrivingSchoolSettings> {
    const snap = await this.ref('drivingSchoolSettings', 'default').get();
    const current = this.tenant.getStore();
    const defaults: DrivingSchoolSettings = {
      schoolName: current.displayName ? `${current.displayName} Sürücü Kursu` : 'Odivon Sürücü Kursu',
      mebInstitutionCode: '',
      city: 'İstanbul',
      district: '',
      phone: '',
      email: current.email ?? '',
      address: '',
      lessonDurationMinutes: 50,
      defaultEExamFee: 900,
      defaultDrivingExamFee: 1350,
      defaultRetakeTrainingFee: 4000,
      defaultCourseFeeB: 18500,
      staff: [
        {
          id: current.userId || 'owner-1',
          fullName: current.displayName || 'Kurum Yöneticisi',
          email: current.email || '',
          role: 'owner',
          active: true,
        },
      ],
    };
    return { ...defaults, ...(snap.data() as Partial<DrivingSchoolSettings> | undefined) };
  }

  async updateSettings(dto: UpdateSchoolSettingsDto): Promise<DrivingSchoolSettings> {
    const current = await this.getSettings();
    const next: DrivingSchoolSettings = {
      ...current,
      ...omitUndefined(dto),
      updatedAt: new Date().toISOString(),
      updatedBy: this.tenant.getUserId(),
    };
    await this.ref('drivingSchoolSettings', 'default').set(next, { merge: true });
    await this.audit('DRIVING_SCHOOL_SETTINGS_UPDATED', 'drivingSchoolSettings', 'default');
    return next;
  }

  // --- Public Demo / Lead Request ---
  async submitDemoRequest(dto: CreateDemoRequestDto) {
    const ref = this.firebase.db.collection('drivingSchoolDemoRequests').doc();
    const emailSent = this.mail
      ? await this.mail.sendDrivingSchoolDemoNotification({
          schoolName: dto.schoolName.trim(),
          contactName: dto.contactName.trim(),
          email: dto.email.trim().toLowerCase(),
          phone: dto.phone?.trim(),
          note: dto.note?.trim(),
          lang: dto.lang?.trim() || 'tr',
        })
      : false;

    const record: DrivingSchoolDemoRequest = {
      id: ref.id,
      schoolName: dto.schoolName.trim(),
      contactName: dto.contactName.trim(),
      email: dto.email.trim().toLowerCase(),
      phone: dto.phone?.trim() ?? '',
      note: dto.note?.trim() ?? '',
      lang: dto.lang?.trim() || 'tr',
      createdAt: new Date().toISOString(),
      emailSent,
    };
    await ref.set(record);
    return { id: record.id, received: true, emailSent };
  }

  // --- Student MEB Document Upload / Preview / Delete ---
  async uploadStudentDocument(studentId: string, docKey: string, dto: UploadStudentDocDto) {
    const key = assertDocKey(docKey);
    const student = await this.get<DrivingSchoolStudent>('drivingSchoolStudents', studentId);
    const cleanBase64 = dto.dataBase64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'Geçersiz dosya içeriği (base64).');
    }
    const sizeBytes = Buffer.byteLength(cleanBase64, 'base64');
    const maxBytes = mediaBucket() ? MAX_R2_DOC_BYTES : MAX_FIRESTORE_DOC_BYTES;
    if (sizeBytes <= 0 || sizeBytes > maxBytes) {
      throw new AppException(
        ErrorCode.DRIVING_SCHOOL_INVALID,
        mediaBucket() ? 'Dosya boyutu en fazla 10 MB olabilir.' : 'Dosya boyutu en fazla 700 KB olabilir.',
      );
    }

    const now = new Date().toISOString();
    const docId = `${studentId}__${key}`;
    const stored: DrivingSchoolStoredDocument = {
      id: docId,
      tenantId: this.tenant.getTenantId(),
      studentId,
      docKey: key,
      fileName: dto.fileName.trim().slice(0, 140),
      mimeType: dto.mimeType,
      sizeBytes,
      dataBase64: cleanBase64,
      uploadedAt: now,
      uploadedBy: this.tenant.getUserId(),
    };
    // R2 when configured: the Firestore document keeps only the metadata and the object key.
    const objectKey = await putBase64(mediaKey(stored.tenantId, 'driving-school-docs', docId), cleanBase64, stored.mimeType);
    await this.ref('drivingSchoolStudentDocs', docId).set(objectKey ? { ...stored, dataBase64: '', mediaKey: objectKey } : stored);

    const fileMeta: DrivingSchoolDocFileMeta = {
      fileName: stored.fileName,
      mimeType: stored.mimeType,
      sizeBytes: stored.sizeBytes,
      uploadedAt: stored.uploadedAt,
      ...(objectKey && this.media ? { mediaUrl: this.media.signedUrl(objectKey) } : {}),
    };
    const nextDocs: Partial<Record<MebDocKey, boolean>> = { ...(student.docs ?? {}), [key]: true };
    const nextFiles: Partial<Record<MebDocKey, DrivingSchoolDocFileMeta>> = { ...(student.docFiles ?? {}), [key]: fileMeta };
    const nextCount = MEB_DOC_KEYS.reduce((acc, k) => acc + (nextDocs[k] ? 1 : 0), 0);

    const updatedStudent = await this.update<DrivingSchoolStudent>('drivingSchoolStudents', studentId, {
      docs: nextDocs,
      docFiles: nextFiles,
      documentCount: nextCount,
    });
    return { student: updatedStudent, file: fileMeta };
  }

  async getStudentDocument(studentId: string, docKey: string): Promise<DrivingSchoolStoredDocument> {
    const key = assertDocKey(docKey);
    await this.get<DrivingSchoolStudent>('drivingSchoolStudents', studentId);
    const snap = await this.ref('drivingSchoolStudentDocs', `${studentId}__${key}`).get();
    const data = snap.data() as DrivingSchoolStoredDocument | undefined;
    if (!snap.exists || !data) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Yüklenmiş evrak dosyası bulunamadı.');
    }
    if (data.mediaKey && !data.dataBase64) {
      const bytes = await getBase64(data.mediaKey);
      if (bytes === null) throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Yüklenmiş evrak dosyası bulunamadı.');
      return { ...data, dataBase64: bytes, mediaUrl: this.media?.signedUrl(data.mediaKey) ?? null };
    }
    return data;
  }

  // --- Bulk Student CSV/Excel Import ---
  async bulkImportStudents(dto: BulkImportStudentsDto) {
    const rows = (dto.students ?? []).slice(0, 200);
    if (!rows.length) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'İçe aktarılacak en az 1 kursiyer satırı gereklidir.');
    }
    const existing = await this.list<DrivingSchoolStudent>('drivingSchoolStudents', { limit: 100 });
    const existingEmails = new Set(existing.items.map((s) => s.email.toLocaleLowerCase('tr')).filter(Boolean));
    const existingTc = new Set(existing.items.map((s) => (s.tcNo ?? '').trim()).filter(Boolean));

    const created: DrivingSchoolStudent[] = [];
    const skipped: Array<{ row: number; fullName: string; reason: string }> = [];

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const fullName = (r.fullName ?? '').trim();
      const email = (r.email ?? '').trim().toLowerCase() || `aday${Date.now()}${i}@kurs.local`;
      const phone = (r.phone ?? '').trim() || '05000000000';
      const tcNo = (r.tcNo ?? '').replace(/\D/g, '').slice(0, 11);

      if (fullName.length < 2) {
        skipped.push({ row: i + 1, fullName: fullName || '-', reason: 'Ad soyad geçersiz' });
        continue;
      }
      if ((r.email && existingEmails.has(email)) || (tcNo && existingTc.has(tcNo))) {
        skipped.push({ row: i + 1, fullName, reason: 'Mükerrer e-posta veya T.C. Kimlik No' });
        continue;
      }

      const item = await this.createStudent({
        fullName,
        email,
        phone,
        licenseClass: (r.licenseClass ?? 'B').trim() || 'B',
        tcNo: tcNo || undefined,
        termId: r.termId?.trim() || undefined,
        transmission: r.transmission === 'auto' ? 'auto' : 'manual',
        bloodGroup: r.bloodGroup?.trim() || undefined,
        contractAmount: typeof r.contractAmount === 'number' && r.contractAmount >= 0 ? r.contractAmount : undefined,
        notes: r.notes?.trim() || undefined,
      });
      existingEmails.add(email);
      if (tcNo) existingTc.add(tcNo);
      created.push(item);
    }

    return { createdCount: created.length, skippedCount: skipped.length, skipped, items: created };
  }

  async deleteStudentDocument(studentId: string, docKey: string, uncheck = false) {
    const key = assertDocKey(docKey);
    const student = await this.get<DrivingSchoolStudent>('drivingSchoolStudents', studentId);
    const docRef = this.ref('drivingSchoolStudentDocs', `${studentId}__${key}`);
    const storedKey = (await docRef.get()).data()?.['mediaKey'] as string | undefined;
    await docRef.delete();
    await deleteMedia(storedKey);

    const nextFiles: Partial<Record<MebDocKey, DrivingSchoolDocFileMeta>> = { ...(student.docFiles ?? {}) };
    delete nextFiles[key];
    const nextDocs: Partial<Record<MebDocKey, boolean>> = { ...(student.docs ?? {}) };
    if (uncheck) nextDocs[key] = false;
    const nextCount = MEB_DOC_KEYS.reduce((acc, k) => acc + (nextDocs[k] ? 1 : 0), 0);

    const updatedStudent = await this.update<DrivingSchoolStudent>('drivingSchoolStudents', studentId, {
      docs: nextDocs,
      docFiles: nextFiles,
      documentCount: nextCount,
    });
    return { student: updatedStudent, deletedKey: key };
  }

  // --- Automated WhatsApp & Email Reminder Center ---
  async reminderCandidates(): Promise<DrivingSchoolReminderCandidate[]> {
    const [studentsRes, lessonsRes, accountsRes, examsRes, vehiclesRes, settings] = await Promise.all([
      this.list<DrivingSchoolStudent>('drivingSchoolStudents', { limit: 100 }),
      this.list<DrivingSchoolLesson>('drivingSchoolLessons', { limit: 100 }),
      this.list<DrivingSchoolAccount>('drivingSchoolAccounts', { limit: 100 }),
      this.list<DrivingSchoolExam>('drivingSchoolExams', { limit: 100 }),
      this.list<DrivingSchoolVehicle>('drivingSchoolVehicles', { limit: 100 }),
      this.getSettings(),
    ]);

    const schoolName = settings.schoolName || 'Odivon Sürücü Kursu';
    const studentById = new Map(studentsRes.items.map((s) => [s.id, s]));
    const studentByName = new Map(studentsRes.items.map((s) => [s.fullName.toLocaleLowerCase('tr'), s]));
    const now = Date.now();
    const todayIso = new Date().toISOString().slice(0, 10);
    const in3DaysIso = new Date(now + 3 * 86_400_000).toISOString().slice(0, 10);
    const in7DaysIso = new Date(now + 7 * 86_400_000).toISOString().slice(0, 10);
    const candidates: DrivingSchoolReminderCandidate[] = [];

    // 1) Upcoming scheduled lessons within 48 hours
    for (const lesson of lessonsRes.items) {
      if (lesson.status !== 'scheduled') continue;
      const startMs = Date.parse(lesson.startsAt);
      if (!Number.isFinite(startMs) || startMs < now - 3_600_000 || startMs > now + 48 * 3_600_000) continue;
      const student = studentById.get(lesson.studentId);
      const dateStr = formatTrDateTime(lesson.startsAt);
      candidates.push({
        id: `lesson-${lesson.id}`,
        category: 'lesson',
        priority: startMs - now <= 12 * 3_600_000 ? 'high' : 'medium',
        title: `Direksiyon Dersi: ${lesson.studentName}`,
        dueLabel: dateStr,
        recipientName: lesson.studentName || student?.fullName || 'Kursiyer',
        recipientEmail: student?.email ?? '',
        recipientPhone: student?.phone ?? '',
        whatsappPhone: normalizeTrPhone(student?.phone ?? ''),
        subject: `${schoolName} — Direksiyon Dersi Hatırlatması (${dateStr})`,
        message: `Merhaba ${lesson.studentName}, ${dateStr} tarihinde ${lesson.instructorName} eğitmenimiz ve ${lesson.vehiclePlate} plakalı araç ile direksiyon dersiniz bulunmaktadır. Lütfen 10 dakika önce hazır bulununuz. — ${schoolName}`,
        targetId: lesson.id,
      });
    }

    // 2) Overdue & due-within-3-days student installments
    for (const acc of accountsRes.items) {
      const student = studentById.get(acc.studentId) ?? studentByName.get(acc.studentName.toLocaleLowerCase('tr'));
      for (const inst of acc.installments ?? []) {
        if (inst.status === 'paid') continue;
        if (inst.dueDate > in3DaysIso) continue;
        const overdue = inst.dueDate < todayIso;
        candidates.push({
          id: `inst-${acc.id}-${inst.id}`,
          category: 'installment',
          priority: overdue ? 'high' : 'medium',
          title: `${overdue ? 'Geciken' : 'Yaklaşan'} Taksit: ${acc.studentName}`,
          dueLabel: `${inst.installmentNo}. Taksit · ${inst.dueDate} (${inst.amount.toLocaleString('tr-TR')} ₺)`,
          recipientName: acc.studentName,
          recipientEmail: student?.email ?? '',
          recipientPhone: student?.phone ?? '',
          whatsappPhone: normalizeTrPhone(student?.phone ?? ''),
          subject: `${schoolName} — ${overdue ? 'Geciken' : 'Yaklaşan'} Taksit Hatırlatması`,
          message: `Merhaba ${acc.studentName}, ${inst.dueDate} vadeli ${inst.installmentNo}. kurs taksitiniz (${inst.amount.toLocaleString('tr-TR')} TL) ${overdue ? 'vadesini geçmiştir' : 'yaklaşmaktadır'}. Ödeme için kursumuzla iletişime geçebilirsiniz. — ${schoolName}`,
          targetId: `${acc.id}:${inst.id}`,
        });
      }
    }

    // 3) Upcoming exams within 7 days
    for (const exam of examsRes.items) {
      const examDay = (exam.examDate || '').slice(0, 10);
      if (!examDay || examDay < todayIso || examDay > in7DaysIso) continue;
      for (const cand of exam.candidates ?? []) {
        if (cand.outcome !== 'pending') continue;
        const student = studentById.get(cand.studentId) ?? studentByName.get(cand.studentName.toLocaleLowerCase('tr'));
        const examKind = exam.type === 'e-exam' ? 'MEB e-Sınav' : 'Direksiyon Uygulama Sınavı';
        const feeNote = cand.feePaid ? '' : ` (${cand.feeAmount.toLocaleString('tr-TR')} TL sınav harcı ödemesi beklenmektedir.)`;
        candidates.push({
          id: `exam-${exam.id}-${cand.id}`,
          category: 'exam',
          priority: !cand.feePaid ? 'high' : 'medium',
          title: `${examKind}: ${cand.studentName}`,
          dueLabel: `${exam.examDate}${exam.location ? ` · ${exam.location}` : ''}`,
          recipientName: cand.studentName,
          recipientEmail: student?.email ?? '',
          recipientPhone: student?.phone ?? '',
          whatsappPhone: normalizeTrPhone(student?.phone ?? ''),
          subject: `${schoolName} — ${examKind} Bilgilendirmesi`,
          message: `Merhaba ${cand.studentName}, ${exam.examDate} tarihinde "${exam.title}" (${examKind}) sınavınız bulunmaktadır.${exam.location ? ` Yer: ${exam.location}.` : ''}${feeNote} Başarılar dileriz. — ${schoolName}`,
          targetId: `${exam.id}:${cand.id}`,
        });
      }
    }

    // 4) Active students missing mandatory MEB documents
    for (const student of studentsRes.items) {
      if (student.status !== 'active') continue;
      const done = student.docs ? MEB_DOC_KEYS.reduce((acc, k) => acc + (student.docs?.[k] ? 1 : 0), 0) : student.documentCount || 0;
      if (done >= MEB_DOC_KEYS.length) continue;
      const missingCount = MEB_DOC_KEYS.length - done;
      candidates.push({
        id: `docs-${student.id}`,
        category: 'missing_docs',
        priority: 'medium',
        title: `Eksik MEB Evrakı: ${student.fullName}`,
        dueLabel: `${done}/${MEB_DOC_KEYS.length} tamamlandı (${missingCount} eksik)`,
        recipientName: student.fullName,
        recipientEmail: student.email,
        recipientPhone: student.phone,
        whatsappPhone: normalizeTrPhone(student.phone),
        subject: `${schoolName} — MEB Eksik Evrak Tamamlama Hatırlatması`,
        message: `Merhaba ${student.fullName}, MEBBİS dönem kaydınızın tamamlanabilmesi için ${missingCount} adet zorunlu MEB belgeniz eksik görünmektedir (${done}/6). Lütfen belgelerinizi en kısa sürede kursumuza iletiniz. — ${schoolName}`,
        targetId: student.id,
      });
    }

    // 5) Vehicles with inspection or insurance due within 30 days
    for (const v of vehiclesRes.items) {
      if (v.status === 'inactive') continue;
      const alerts: string[] = [];
      for (const [label, iso] of [
        ['Muayene', v.inspectionDate],
        ['Trafik Sigortası', v.insuranceDate],
        ['Kasko', v.kaskoDate ?? ''],
      ] as const) {
        if (!iso) continue;
        const days = Math.ceil((Date.parse(iso) - now) / 86_400_000);
        if (Number.isFinite(days) && days <= 30) {
          alerts.push(days < 0 ? `${label} ${Math.abs(days)} gün geçti` : `${label} ${days} gün kaldı`);
        }
      }
      if (!alerts.length) continue;
      candidates.push({
        id: `veh-${v.id}`,
        category: 'vehicle_due',
        priority: alerts.some((a) => a.includes('geçti')) ? 'high' : 'medium',
        title: `Filo Uyarısı: ${v.plate} (${v.brand} ${v.model})`,
        dueLabel: alerts.join(' · '),
        recipientName: settings.schoolName || 'Kurum Yöneticisi',
        recipientEmail: settings.email || this.tenant.getStore().email || '',
        recipientPhone: settings.phone || '',
        whatsappPhone: normalizeTrPhone(settings.phone || ''),
        subject: `${schoolName} — Araç Evrak Uyarısı (${v.plate})`,
        message: `${v.plate} plakalı ${v.brand} ${v.model} eğitim aracı için yaklaşan/geçen tarih uyarısı: ${alerts.join(', ')}. — ${schoolName}`,
        targetId: v.id,
      });
    }

    return candidates.sort((a, b) => Number(b.priority === 'high') - Number(a.priority === 'high'));
  }

  async reminderHistory(): Promise<DrivingSchoolReminderRecord[]> {
    const snap = await this.collection('drivingSchoolReminders').limit(200).get();
    return snap.docs
      .map((d) => d.data() as DrivingSchoolReminderRecord)
      .sort((a, b) => (b.sentAt || '').localeCompare(a.sentAt || ''))
      .slice(0, 100);
  }

  async sendReminder(dto: SendReminderDto): Promise<DrivingSchoolReminderRecord> {
    const settings = await this.getSettings();
    let status: DrivingSchoolReminderRecord['status'] = 'logged';

    if (dto.channel === 'email') {
      const to = dto.recipientEmail?.trim();
      if (!to) {
        throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'E-posta göndermek için geçerli alıcı e-posta adresi gereklidir.');
      }
      const ok = this.mail
        ? await this.mail.sendDrivingSchoolReminderEmail({
            to,
            recipientName: dto.recipientName.trim(),
            schoolName: settings.schoolName || 'Odivon Sürücü Kursu',
            subject: dto.subject.trim(),
            message: dto.message.trim(),
            categoryLabel: REMINDER_CATEGORY_LABELS[dto.category],
          })
        : false;
      status = ok ? 'sent' : 'failed';
    } else if (dto.channel === 'sms') {
      const phone = dto.recipientPhone?.trim();
      if (!phone) {
        throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'SMS göndermek için geçerli cep telefonu gereklidir.');
      }
      const res = this.sms
        ? await this.sms.send({
            phone,
            message: dto.message.trim(),
            provider: settings.smsProvider,
            header: settings.smsHeader,
          })
        : { sent: false };
      status = res.sent ? 'sent' : 'failed';
    } else if (
      dto.channel === 'whatsapp' &&
      settings.whatsappProvider === 'meta_cloud' &&
      settings.whatsappPhoneNumberId?.trim() &&
      settings.whatsappAccessToken?.trim()
    ) {
      const to = normalizeTrPhone(dto.recipientPhone ?? '');
      if (!to) {
        throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'WhatsApp API gönderimi için geçerli cep telefonu gereklidir.');
      }
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(settings.whatsappPhoneNumberId.trim())}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${settings.whatsappAccessToken.trim()}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to,
            type: 'text',
            text: { preview_url: false, body: dto.message.trim() },
          }),
        },
      ).catch(() => null);
      status = res?.ok ? 'sent' : 'failed';
    }

    const ref = this.collection('drivingSchoolReminders').doc();
    const record: DrivingSchoolReminderRecord = {
      id: ref.id,
      tenantId: this.tenant.getTenantId(),
      channel: dto.channel,
      category: dto.category,
      recipientName: dto.recipientName.trim(),
      recipientEmail: dto.recipientEmail?.trim() ?? '',
      recipientPhone: dto.recipientPhone?.trim() ?? '',
      subject: dto.subject.trim(),
      message: dto.message.trim(),
      targetId: dto.targetId?.trim() ?? '',
      status,
      sentAt: new Date().toISOString(),
      sentBy: this.tenant.getUserId(),
    };
    await ref.set(record);
    return record;
  }

  // --- Fleet Fuel & Maintenance Expenses + Instructor Monthly Payroll ---
  vehicleExpenses(query: ListDrivingSchoolQueryDto) {
    return this.list<DrivingSchoolVehicleExpense>('drivingSchoolVehicleExpenses', query);
  }

  async createVehicleExpense(dto: CreateVehicleExpenseDto) {
    const vehicle = await this.get<DrivingSchoolVehicle>('drivingSchoolVehicles', dto.vehicleId);
    const expense = await this.create<DrivingSchoolVehicleExpense>('drivingSchoolVehicleExpenses', {
      vehicleId: vehicle.id,
      vehiclePlate: vehicle.plate,
      type: dto.type,
      amount: dto.amount,
      liters: dto.liters,
      odometerKm: dto.odometerKm,
      date: dto.date,
      notes: dto.notes ?? '',
    });

    if (typeof dto.odometerKm === 'number' && dto.odometerKm > (vehicle.odometerKm ?? 0)) {
      await this.update<DrivingSchoolVehicle>('drivingSchoolVehicles', vehicle.id, { odometerKm: dto.odometerKm });
    }

    const catMap: Record<CreateVehicleExpenseDto['type'], string> = {
      fuel: 'Araç Yakıt',
      maintenance: 'Araç Bakım / Onarım',
      insurance: 'Trafik Sigortası / Kasko',
      inspection: 'TÜVTÜRK Muayene',
      other: 'Diğer Filo Gideri',
    };
    await this.createTransaction({
      type: 'expense',
      category: catMap[dto.type],
      description: `${vehicle.plate} (${vehicle.brand} ${vehicle.model})${dto.liters ? ` · ${dto.liters} L` : ''}${dto.notes ? ` — ${dto.notes}` : ''}`,
      amount: dto.amount,
      method: 'card',
      date: dto.date,
    });
    return expense;
  }

  async monthlyPayroll(month?: string) {
    const targetMonth = month && /^\d{4}-\d{2}$/.test(month) ? month : new Date().toISOString().slice(0, 7);
    const [instructorsRes, lessonsRes, vehiclesRes, expensesRes, settings] = await Promise.all([
      this.list<DrivingSchoolInstructor>('drivingSchoolInstructors', { limit: 100 }),
      this.list<DrivingSchoolLesson>('drivingSchoolLessons', { limit: 100 }),
      this.list<DrivingSchoolVehicle>('drivingSchoolVehicles', { limit: 100 }),
      this.list<DrivingSchoolVehicleExpense>('drivingSchoolVehicleExpenses', { limit: 100 }),
      this.getSettings(),
    ]);

    const unitMinutes = Math.max(30, settings.lessonDurationMinutes || 50);
    const monthLessons = lessonsRes.items.filter((l) => (l.startsAt || '').slice(0, 7) === targetMonth);
    const monthExpenses = expensesRes.items.filter((e) => (e.date || '').slice(0, 7) === targetMonth);

    const instructors = instructorsRes.items.map((inst) => {
      const own = monthLessons.filter((l) => l.instructorId === inst.id && l.status === 'completed');
      let totalMinutes = 0;
      let simulatorLessons = 0;
      let trafficLessons = 0;
      for (const l of own) {
        const diff = Math.max(unitMinutes, Math.round((Date.parse(l.endsAt) - Date.parse(l.startsAt)) / 60_000) || unitMinutes);
        totalMinutes += diff;
        if (l.lessonType === 'simulator') simulatorLessons += 1;
        else trafficLessons += 1;
      }
      const lessonUnits = Math.round((totalMinutes / unitMinutes) * 10) / 10;
      const hourlyRate = inst.hourlyRate ?? 350;
      const totalEarned = Math.round(lessonUnits * hourlyRate);
      const maxMonthlyUnits = (inst.maxWeeklyHours ?? 40) * 4;
      return {
        instructorId: inst.id,
        fullName: inst.fullName,
        certificateNumber: inst.certificateNumber,
        status: inst.status,
        completedLessons: own.length,
        simulatorLessons,
        trafficLessons,
        lessonUnits,
        hourlyRate,
        totalEarned,
        utilizationPct: maxMonthlyUnits > 0 ? Math.min(100, Math.round((lessonUnits / maxMonthlyUnits) * 100)) : 0,
      };
    });

    const fleet = vehiclesRes.items.map((v) => {
      const vExp = monthExpenses.filter((e) => e.vehicleId === v.id);
      const fuelCost = vExp.filter((e) => e.type === 'fuel').reduce((s, e) => s + e.amount, 0);
      const maintenanceCost = vExp.filter((e) => e.type !== 'fuel').reduce((s, e) => s + e.amount, 0);
      const totalLiters = vExp.reduce((s, e) => s + (e.liters ?? 0), 0);
      const lessonCount = monthLessons.filter((l) => l.vehicleId === v.id && l.status === 'completed').length;
      return {
        vehicleId: v.id,
        plate: v.plate,
        model: `${v.brand} ${v.model}`,
        odometerKm: v.odometerKm ?? 0,
        lessonCount,
        fuelCost,
        maintenanceCost,
        totalCost: fuelCost + maintenanceCost,
        totalLiters: Math.round(totalLiters * 10) / 10,
      };
    });

    return {
      month: targetMonth,
      totalPayroll: instructors.reduce((s, i) => s + i.totalEarned, 0),
      totalFleetCost: fleet.reduce((s, f) => s + f.totalCost, 0),
      instructors,
      fleet,
      expenses: monthExpenses,
    };
  }

  // --- Lead CRM & Public Online Pre-Registration ---
  leads(query: ListDrivingSchoolQueryDto) {
    return this.list<DrivingSchoolLead>('drivingSchoolLeads', query);
  }

  createLead(dto: CreateLeadDto) {
    return this.create<DrivingSchoolLead>('drivingSchoolLeads', {
      fullName: dto.fullName.trim(),
      phone: dto.phone.trim(),
      email: dto.email?.trim().toLowerCase() ?? '',
      licenseClass: dto.licenseClass?.trim() || 'B',
      transmission: dto.transmission ?? 'manual',
      preferredTerm: dto.preferredTerm?.trim() ?? '',
      source: dto.source?.trim() || 'manual',
      status: 'new',
      notes: dto.notes?.trim() ?? '',
    });
  }

  updateLead(id: string, dto: UpdateLeadDto) {
    return this.update<DrivingSchoolLead>('drivingSchoolLeads', id, dto);
  }

  async convertLeadToStudent(id: string) {
    const lead = await this.get<DrivingSchoolLead>('drivingSchoolLeads', id);
    if (lead.status === 'converted' && lead.convertedStudentId) {
      return { lead, student: await this.get<DrivingSchoolStudent>('drivingSchoolStudents', lead.convertedStudentId) };
    }
    const student = await this.createStudent({
      fullName: lead.fullName,
      email: lead.email || `aday-${lead.id.slice(0, 6)}@kurs.local`,
      phone: lead.phone,
      licenseClass: lead.licenseClass || 'B',
      transmission: lead.transmission,
      notes: lead.notes,
    });
    const updatedLead = await this.update<DrivingSchoolLead>('drivingSchoolLeads', id, {
      status: 'converted',
      convertedStudentId: student.id,
    });
    return { lead: updatedLead, student };
  }

  async resolvePublicSchool(rawCode: string) {
    const code = (rawCode ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
    if (!code) throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Geçersiz kurum başvuru kodu.');
    const codeSnap = await this.firebase.db.collection('drivingSchoolReferralCodes').doc(code).get();
    const entry = codeSnap.data() as { tenantId: string } | undefined;
    if (!codeSnap.exists || !entry?.tenantId) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Sürücü kursu bulunamadı.');
    }
    const settingsSnap = await this.firebase.db
      .collection(tenantCollectionPath(entry.tenantId, 'drivingSchoolSettings'))
      .doc('default')
      .get();
    const settings = (settingsSnap.data() as Partial<DrivingSchoolSettings> | undefined) ?? {};
    return {
      code,
      schoolName: settings.schoolName || 'Odivon Sürücü Kursu',
      city: settings.city || '',
      district: settings.district || '',
      phone: settings.phone || '',
      address: settings.address || '',
    };
  }

  async submitPublicPreRegister(dto: PublicPreRegisterDto) {
    const code = (dto.schoolCode ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
    const codeSnap = await this.firebase.db.collection('drivingSchoolReferralCodes').doc(code).get();
    const entry = codeSnap.data() as { tenantId: string } | undefined;
    if (!codeSnap.exists || !entry?.tenantId) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Sürücü kursu başvuru kodu geçersiz.');
    }
    const tenantId = entry.tenantId;
    const col = this.firebase.db.collection(tenantCollectionPath(tenantId, 'drivingSchoolLeads'));
    const ref = col.doc();
    const now = new Date().toISOString();
    const lead: DrivingSchoolLead = {
      ...createBaseFields(ref.id, 'public:pre-register', now),
      id: ref.id,
      tenantId,
      fullName: dto.fullName.trim(),
      phone: dto.phone.trim(),
      email: dto.email?.trim().toLowerCase() ?? '',
      licenseClass: dto.licenseClass?.trim() || 'B',
      transmission: dto.transmission ?? 'manual',
      preferredTerm: dto.preferredTerm?.trim() ?? '',
      source: 'online-form',
      status: 'new',
      notes: dto.notes?.trim() ?? '',
    };
    await ref.set(lead);

    const settingsSnap = await this.firebase.db
      .collection(tenantCollectionPath(tenantId, 'drivingSchoolSettings'))
      .doc('default')
      .get();
    const settings = (settingsSnap.data() as Partial<DrivingSchoolSettings> | undefined) ?? {};
    if (this.mail && settings.email) {
      await this.mail
        .sendDrivingSchoolReminderEmail({
          to: settings.email,
          recipientName: settings.schoolName || 'Kurum Yöneticisi',
          schoolName: settings.schoolName || 'Odivon Driving School',
          subject: `Yeni Online Ön Kayıt: ${lead.fullName} (${lead.licenseClass})`,
          categoryLabel: 'Online Ön Kayıt Başvurusu',
          message: `Ad Soyad: ${lead.fullName}\nTelefon: ${lead.phone}\nEhliyet Sınıfı: ${lead.licenseClass} (${lead.transmission === 'auto' ? 'Otomatik' : 'Manuel'})\nNot: ${lead.notes || '—'}\n\nPaneldeki Ön Kayıt / CRM ekranından tek tıkla kesin kayda dönüştürebilirsiniz.`,
        })
        .catch(() => undefined);
    }

    return { id: lead.id, received: true };
  }

  // --- Practice Question Bank (DB-backed: tenant + optional global pool) ---
  async practiceQuestions(query: ListPracticeQuestionsQueryDto): Promise<DrivingSchoolPracticeQuestion[]> {
    const [tenantSnap, globalSnap] = await Promise.all([
      this.collection('drivingSchoolPracticeQuestions').limit(500).get(),
      this.firebase.db.collection(DS_GLOBAL_PRACTICE_QUESTIONS).limit(500).get().catch(() => null),
    ]);
    const tenantItems = tenantSnap.docs
      .map((d) => ({ ...(d.data() as DrivingSchoolPracticeQuestion), id: d.id, scope: 'tenant' as const }))
      .filter((q) => !q.deletedAt);
    const globalItems = (globalSnap?.docs ?? [])
      .map((d) => ({ ...(d.data() as DrivingSchoolPracticeQuestion), id: d.id, scope: 'global' as const }))
      .filter((q) => !q.deletedAt);

    const search = query.search?.trim().toLocaleLowerCase('tr') ?? '';
    const category = query.category?.trim() ?? '';

    return [...tenantItems, ...globalItems]
      .filter((q) => !category || q.category === category)
      .filter(
        (q) =>
          !search ||
          q.prompt.toLocaleLowerCase('tr').includes(search) ||
          (q.explanation ?? '').toLocaleLowerCase('tr').includes(search) ||
          (q.options ?? []).some((opt) => opt.toLocaleLowerCase('tr').includes(search)),
      )
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  }

  createPracticeQuestion(dto: CreatePracticeQuestionDto): Promise<DrivingSchoolPracticeQuestion> {
    return this.create<DrivingSchoolPracticeQuestion>('drivingSchoolPracticeQuestions', {
      category: dto.category,
      prompt: dto.prompt.trim(),
      imageUrl: dto.imageUrl?.trim() || null,
      videoUrl: dto.videoUrl?.trim() || null,
      options: [
        dto.options[0].trim(),
        dto.options[1].trim(),
        dto.options[2].trim(),
        dto.options[3].trim(),
      ],
      answerIndex: dto.answerIndex,
      explanation: dto.explanation?.trim() ?? '',
      scope: 'tenant',
      active: dto.active ?? true,
    });
  }

  updatePracticeQuestion(id: string, dto: UpdatePracticeQuestionDto): Promise<DrivingSchoolPracticeQuestion> {
    return this.update<DrivingSchoolPracticeQuestion>('drivingSchoolPracticeQuestions', id, {
      ...(dto.category !== undefined ? { category: dto.category } : {}),
      ...(dto.prompt !== undefined ? { prompt: dto.prompt.trim() } : {}),
      ...(dto.imageUrl !== undefined ? { imageUrl: dto.imageUrl ? dto.imageUrl.trim() : null } : {}),
      ...(dto.videoUrl !== undefined ? { videoUrl: dto.videoUrl ? dto.videoUrl.trim() : null } : {}),
      ...(dto.options !== undefined
        ? {
            options: [
              dto.options[0].trim(),
              dto.options[1].trim(),
              dto.options[2].trim(),
              dto.options[3].trim(),
            ] as [string, string, string, string],
          }
        : {}),
      ...(dto.answerIndex !== undefined ? { answerIndex: dto.answerIndex } : {}),
      ...(dto.explanation !== undefined ? { explanation: dto.explanation.trim() } : {}),
      ...(dto.active !== undefined ? { active: dto.active } : {}),
    });
  }

  // --- 34-Hour MEB Theory Class Schedule & Attendance ---
  theorySessions(query: ListDrivingSchoolQueryDto) {
    return this.list<DrivingSchoolTheorySession>('drivingSchoolTheorySessions', query);
  }

  createTheorySession(dto: CreateTheorySessionDto): Promise<DrivingSchoolTheorySession> {
    return this.create<DrivingSchoolTheorySession>('drivingSchoolTheorySessions', {
      termId: dto.termId?.trim() ?? '',
      subject: dto.subject,
      title: dto.title.trim(),
      instructorName: dto.instructorName?.trim() ?? '',
      classroom: dto.classroom?.trim() || 'Derslik 1',
      date: dto.date,
      startTime: dto.startTime?.trim() || '18:00',
      hours: dto.hours,
      attendeeIds: dto.attendeeIds ?? [],
      notes: dto.notes?.trim() ?? '',
    });
  }

  updateTheorySession(id: string, dto: UpdateTheorySessionDto): Promise<DrivingSchoolTheorySession> {
    return this.update<DrivingSchoolTheorySession>('drivingSchoolTheorySessions', id, {
      ...(dto.termId !== undefined ? { termId: dto.termId.trim() } : {}),
      ...(dto.subject !== undefined ? { subject: dto.subject } : {}),
      ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
      ...(dto.instructorName !== undefined ? { instructorName: dto.instructorName.trim() } : {}),
      ...(dto.classroom !== undefined ? { classroom: dto.classroom.trim() } : {}),
      ...(dto.date !== undefined ? { date: dto.date } : {}),
      ...(dto.startTime !== undefined ? { startTime: dto.startTime.trim() } : {}),
      ...(dto.hours !== undefined ? { hours: dto.hours } : {}),
      ...(dto.attendeeIds !== undefined ? { attendeeIds: dto.attendeeIds } : {}),
      ...(dto.notes !== undefined ? { notes: dto.notes.trim() } : {}),
    });
  }

  setTheoryAttendance(id: string, attendeeIds: string[]): Promise<DrivingSchoolTheorySession> {
    return this.update<DrivingSchoolTheorySession>('drivingSchoolTheorySessions', id, { attendeeIds });
  }

  // --- MEB Ek-2 Driving Maneuver Evaluation Scorecard ---
  drivingEvaluations(query: ListDrivingSchoolQueryDto) {
    return this.list<DrivingSchoolDrivingEvaluation>('drivingSchoolDrivingEvaluations', query);
  }

  createDrivingEvaluation(dto: CreateDrivingEvaluationDto): Promise<DrivingSchoolDrivingEvaluation> {
    return this.create<DrivingSchoolDrivingEvaluation>('drivingSchoolDrivingEvaluations', {
      studentId: dto.studentId,
      studentName: dto.studentName.trim(),
      licenseClass: dto.licenseClass?.trim() || 'B',
      instructorName: dto.instructorName?.trim() ?? '',
      vehiclePlate: dto.vehiclePlate ? normalizePlate(dto.vehiclePlate) : '',
      date: dto.date,
      lessonNo: dto.lessonNo,
      ratings: dto.ratings,
      examReady: dto.examReady,
      notes: dto.notes?.trim() ?? '',
    });
  }

  updateDrivingEvaluation(id: string, dto: UpdateDrivingEvaluationDto): Promise<DrivingSchoolDrivingEvaluation> {
    return this.update<DrivingSchoolDrivingEvaluation>('drivingSchoolDrivingEvaluations', id, {
      ...(dto.studentId !== undefined ? { studentId: dto.studentId } : {}),
      ...(dto.studentName !== undefined ? { studentName: dto.studentName.trim() } : {}),
      ...(dto.licenseClass !== undefined ? { licenseClass: dto.licenseClass.trim() } : {}),
      ...(dto.instructorName !== undefined ? { instructorName: dto.instructorName.trim() } : {}),
      ...(dto.vehiclePlate !== undefined ? { vehiclePlate: normalizePlate(dto.vehiclePlate) } : {}),
      ...(dto.date !== undefined ? { date: dto.date } : {}),
      ...(dto.lessonNo !== undefined ? { lessonNo: dto.lessonNo } : {}),
      ...(dto.ratings !== undefined ? { ratings: dto.ratings } : {}),
      ...(dto.examReady !== undefined ? { examReady: dto.examReady } : {}),
      ...(dto.notes !== undefined ? { notes: dto.notes.trim() } : {}),
    });
  }

  // --- Multi-Branch Management ---
  branches(query: ListDrivingSchoolQueryDto) {
    return this.list<DrivingSchoolBranch>('drivingSchoolBranches', query);
  }

  createBranch(dto: CreateBranchDto): Promise<DrivingSchoolBranch> {
    return this.create<DrivingSchoolBranch>('drivingSchoolBranches', {
      name: dto.name.trim(),
      city: dto.city.trim(),
      district: dto.district?.trim() ?? '',
      mebCode: dto.mebCode?.trim() ?? '',
      phone: dto.phone?.trim() ?? '',
      isMain: Boolean(dto.isMain),
    });
  }

  updateBranch(id: string, dto: UpdateBranchDto): Promise<DrivingSchoolBranch> {
    return this.update<DrivingSchoolBranch>('drivingSchoolBranches', id, {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.city !== undefined ? { city: dto.city.trim() } : {}),
      ...(dto.district !== undefined ? { district: dto.district.trim() } : {}),
      ...(dto.mebCode !== undefined ? { mebCode: dto.mebCode.trim() } : {}),
      ...(dto.phone !== undefined ? { phone: dto.phone.trim() } : {}),
      ...(dto.isMain !== undefined ? { isMain: dto.isMain } : {}),
    });
  }

  async removeBranch(id: string) {
    const current = await this.get<DrivingSchoolBranch>('drivingSchoolBranches', id);
    if (current.isMain) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'Ana şube silinemez.');
    }
    return this.softDelete('drivingSchoolBranches', id);
  }

  remove(collection: Exclude<SchoolCollection, 'drivingSchoolAuditLogs' | 'drivingSchoolSettings' | 'drivingSchoolStudentDocs' | 'drivingSchoolReminders'>, id: string) {
    return this.softDelete(collection, id);
  }

  private async list<T extends DrivingSchoolDocument>(collection: SchoolCollection, query: ListDrivingSchoolQueryDto): Promise<PaginatedResult<T>> {
    const snapshot = await this.collection(collection).limit(500).get();
    const search = query.search?.trim().toLocaleLowerCase('tr') ?? '';
    let items = snapshot.docs
      .map((d) => d.data() as T)
      .filter((x) => !x.deletedAt)
      .filter((x) => !query.status || (x as T & { status?: string }).status === query.status)
      .filter((x) => !search || JSON.stringify(x).toLocaleLowerCase('tr').includes(search))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (query.cursor) {
      const cursorIndex = items.findIndex((x) => x.id === query.cursor);
      if (cursorIndex >= 0) items = items.slice(cursorIndex + 1);
    }
    const limit = Math.min(query.limit ?? 25, 100);
    const page = items.slice(0, limit);
    return new PaginatedResult(page, limit, items.length > limit ? (page.at(-1)?.id ?? null) : null);
  }

  private async get<T extends DrivingSchoolDocument>(collection: SchoolCollection, id: string): Promise<T> {
    const snapshot = await this.ref(collection, id).get();
    const item = snapshot.data() as T | undefined;
    if (!item || item.deletedAt) throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Kayıt bulunamadı.');
    return item;
  }

  private async create<T extends DrivingSchoolDocument>(
    collection: SchoolCollection,
    fields: Omit<Partial<T>, keyof ReturnType<typeof createBaseFields> | 'id' | 'tenantId'>,
  ): Promise<T> {
    const ref = this.collection(collection).doc();
    const item = {
      ...createBaseFields(ref.id, this.tenant.getUserId()),
      id: ref.id,
      tenantId: this.tenant.getTenantId(),
      ...omitUndefined(fields as Record<string, unknown>),
    } as unknown as T;
    await ref.create(item);
    await this.audit('DRIVING_SCHOOL_RECORD_CREATED', collection, ref.id);
    return item;
  }

  private async update<T extends DrivingSchoolDocument>(collection: SchoolCollection, id: string, fields: Partial<T>): Promise<T> {
    const current = await this.get<T>(collection, id);
    const patch = sanitize({ ...omitUndefined(fields as Record<string, unknown>), ...touchBaseFields(this.tenant.getUserId()) });
    await this.ref(collection, id).update(patch);
    await this.audit('DRIVING_SCHOOL_RECORD_UPDATED', collection, id);
    return { ...current, ...patch } as T;
  }

  private async softDelete(collection: SchoolCollection, id: string) {
    await this.get(collection, id);
    const now = new Date().toISOString();
    await this.ref(collection, id).update({ deletedAt: now, ...touchBaseFields(this.tenant.getUserId(), now) });
    await this.audit('DRIVING_SCHOOL_RECORD_DELETED', collection, id);
    return { id };
  }

  private async readLessonLinks(tx: Transaction, studentId: string, instructorId: string, vehicleId: string) {
    const refs = [
      this.ref('drivingSchoolStudents', studentId),
      this.ref('drivingSchoolInstructors', instructorId),
      this.ref('drivingSchoolVehicles', vehicleId),
    ];
    const [student, instructor, vehicle] = await tx.getAll(...refs);
    const sData = student.data();
    const iData = instructor.data();
    const vData = vehicle.data();
    if (!student.exists || !instructor.exists || !vehicle.exists || sData?.deletedAt || iData?.deletedAt || vData?.deletedAt) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Öğrenci, eğitmen veya araç bulunamadı.');
    }
    return {
      studentName: sData?.fullName as string,
      instructorName: iData?.fullName as string,
      vehiclePlate: vData?.plate as string,
    };
  }

  private async assertNoConflict(
    tx: Transaction,
    candidate: { id: string; studentId: string; instructorId: string; vehicleId: string; startsAt: string; endsAt: string },
  ) {
    const snapshot = await tx.get(this.collection('drivingSchoolLessons').where('status', 'in', ['scheduled', 'postponed']));
    const conflict = snapshot.docs.map((d) => d.data() as DrivingSchoolLesson).find((x) => lessonConflicts(x, candidate));
    if (conflict) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_CONFLICT, 'Seçilen zaman aralığında öğrenci, eğitmen veya araç kullanımda.', {
        conflictId: conflict.id,
      });
    }
  }

  private collection(name: SchoolCollection) {
    return this.firebase.db.collection(tenantCollectionPath(this.tenant.getTenantId(), name));
  }

  private ref(name: SchoolCollection, id: string): DocumentReference {
    return this.collection(name).doc(id);
  }

  private async audit(action: string, entity: string, entityId: string) {
    await writeAuditLog(this.collection('drivingSchoolAuditLogs'), 'drivingSchoolAuditLogs', this.tenant.getTenantId(), {
      action,
      entity,
      entityId,
      userId: this.tenant.getUserId(),
      timestamp: new Date().toISOString(),
    });
  }
}

function assertDateRange(start: string, end: string) {
  if (!Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end)) || Date.parse(end) <= Date.parse(start)) {
    throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'Ders bitişi başlangıçtan sonra olmalıdır.');
  }
}

export function lessonConflicts(
  existing: Pick<DrivingSchoolLesson, 'id' | 'studentId' | 'instructorId' | 'vehicleId' | 'startsAt' | 'endsAt' | 'deletedAt'>,
  candidate: { id: string; studentId: string; instructorId: string; vehicleId: string; startsAt: string; endsAt: string },
) {
  return (
    existing.id !== candidate.id &&
    !existing.deletedAt &&
    existing.startsAt < candidate.endsAt &&
    existing.endsAt > candidate.startsAt &&
    (existing.studentId === candidate.studentId ||
      existing.instructorId === candidate.instructorId ||
      existing.vehicleId === candidate.vehicleId)
  );
}

function normalizePlate(value: string) {
  return value.toLocaleUpperCase('tr').replace(/\s+/g, ' ').trim();
}

function sanitize(input: Record<string, unknown>) {
  const forbidden = new Set(['id', 'tenantId', 'createdAt', 'createdBy', 'deletedAt']);
  return Object.fromEntries(Object.entries(input).filter(([key, value]) => !forbidden.has(key) && value !== undefined));
}

function assertDocKey(raw: string): MebDocKey {
  if (!MEB_DOC_KEYS.includes(raw as MebDocKey)) {
    throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, `Geçersiz MEB belge türü: ${raw}`);
  }
  return raw as MebDocKey;
}

function normalizeTrPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('90') && digits.length >= 12) return digits;
  if (digits.startsWith('0') && digits.length === 11) return `9${digits}`;
  if (digits.length === 10) return `90${digits}`;
  return digits;
}

function formatTrDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Istanbul',
  }).format(d);
}

function escapeXmlValue(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildGibUblTrXml(input: {
  invoiceNo: string;
  issueDate: string;
  sellerName: string;
  sellerTaxOffice: string;
  sellerTaxNumber: string;
  sellerCity: string;
  sellerDistrict: string;
  sellerAddress: string;
  buyerName: string;
  buyerTcNo: string;
  buyerAddress: string;
  lineDescription: string;
  netAmount: number;
  vatRate: number;
  vatAmount: number;
  totalAmount: number;
}): string {
  const e = escapeXmlValue;
  const uuid = randomUUID();
  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:UBLVersionID>2.1</cbc:UBLVersionID>
  <cbc:CustomizationID>TR1.2</cbc:CustomizationID>
  <cbc:ProfileID>EARSIVFATURA</cbc:ProfileID>
  <cbc:ID>${e(input.invoiceNo)}</cbc:ID>
  <cbc:CopyIndicator>false</cbc:CopyIndicator>
  <cbc:UUID>${uuid}</cbc:UUID>
  <cbc:IssueDate>${e(input.issueDate)}</cbc:IssueDate>
  <cbc:InvoiceTypeCode>SATIS</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>TRY</cbc:DocumentCurrencyCode>
  <cbc:LineCountNumeric>1</cbc:LineCountNumeric>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cac:PartyIdentification><cbc:ID schemeID="VKN">${e(input.sellerTaxNumber)}</cbc:ID></cac:PartyIdentification>
      <cac:PartyName><cbc:Name>${e(input.sellerName)}</cbc:Name></cac:PartyName>
      <cac:PostalAddress>
        <cbc:StreetName>${e(input.sellerAddress || input.sellerCity)}</cbc:StreetName>
        <cbc:CitySubdivisionName>${e(input.sellerDistrict || '-')}</cbc:CitySubdivisionName>
        <cbc:CityName>${e(input.sellerCity)}</cbc:CityName>
        <cac:Country><cbc:Name>Türkiye</cbc:Name></cac:Country>
      </cac:PostalAddress>
      <cac:PartyTaxScheme><cac:TaxScheme><cbc:Name>${e(input.sellerTaxOffice || '-')}</cbc:Name></cac:TaxScheme></cac:PartyTaxScheme>
    </cac:Party>
  </cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>
    <cac:Party>
      <cac:PartyIdentification><cbc:ID schemeID="TCKN">${e(input.buyerTcNo)}</cbc:ID></cac:PartyIdentification>
      <cac:PartyName><cbc:Name>${e(input.buyerName)}</cbc:Name></cac:PartyName>
      <cac:PostalAddress>
        <cbc:StreetName>${e(input.buyerAddress)}</cbc:StreetName>
        <cac:Country><cbc:Name>Türkiye</cbc:Name></cac:Country>
      </cac:PostalAddress>
    </cac:Party>
  </cac:AccountingCustomerParty>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="TRY">${input.vatAmount.toFixed(2)}</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="TRY">${input.netAmount.toFixed(2)}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="TRY">${input.vatAmount.toFixed(2)}</cbc:TaxAmount>
      <cbc:Percent>${input.vatRate}</cbc:Percent>
      <cac:TaxCategory><cac:TaxScheme><cbc:Name>KDV</cbc:Name><cbc:TaxTypeCode>0015</cbc:TaxTypeCode></cac:TaxScheme></cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="TRY">${input.netAmount.toFixed(2)}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="TRY">${input.netAmount.toFixed(2)}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="TRY">${input.totalAmount.toFixed(2)}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="TRY">${input.totalAmount.toFixed(2)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
  <cac:InvoiceLine>
    <cbc:ID>1</cbc:ID>
    <cbc:InvoicedQuantity unitCode="C62">1</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="TRY">${input.netAmount.toFixed(2)}</cbc:LineExtensionAmount>
    <cac:Item><cbc:Name>${e(input.lineDescription)}</cbc:Name></cac:Item>
    <cac:Price><cbc:PriceAmount currencyID="TRY">${input.netAmount.toFixed(2)}</cbc:PriceAmount></cac:Price>
  </cac:InvoiceLine>
</Invoice>`;
}
