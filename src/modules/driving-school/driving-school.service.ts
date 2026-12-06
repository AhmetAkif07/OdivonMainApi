import { randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { deleteMedia, getBase64, mediaKey, putBase64 } from '../../shared/media/media-store';
import { DocumentReference, Transaction } from 'firebase-admin/firestore';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { createBaseFields, omitUndefined, touchBaseFields } from '../../shared/firestore/base-document';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { tenantCollectionPath } from '../../shared/firebase/firestore-path';
import { PaginatedResult } from '../../shared/http/paginated.result';
import { MailService } from '../../shared/mail/mail.service';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import {
  AddExamCandidateDto,
  CreateAccountDto,
  CreateDemoRequestDto,
  CreateExamDto,
  CreateInstructorDto,
  CreateLessonDto,
  CreateStudentDto,
  CreateTermDto,
  CreateTransactionDto,
  CreateVehicleDto,
  ListDrivingSchoolQueryDto,
  SendReminderDto,
  UpdateExamCandidateDto,
  UpdateExamDto,
  UpdateInstructorDto,
  UpdateLessonDto,
  UpdateSchoolSettingsDto,
  UpdateStudentDto,
  UpdateTermDto,
  UpdateVehicleDto,
  UploadStudentDocDto,
} from './driving-school.dto';
import {
  DrivingSchoolAccount,
  DrivingSchoolDemoRequest,
  DrivingSchoolDocFileMeta,
  DrivingSchoolDocument,
  DrivingSchoolExam,
  DrivingSchoolExamCandidate,
  DrivingSchoolInstallment,
  DrivingSchoolInstructor,
  DrivingSchoolLesson,
  DrivingSchoolPaymentMethod,
  DrivingSchoolReminderCandidate,
  DrivingSchoolReminderCategory,
  DrivingSchoolReminderRecord,
  DrivingSchoolSettings,
  DrivingSchoolStoredDocument,
  DrivingSchoolStudent,
  DrivingSchoolTerm,
  DrivingSchoolTransaction,
  DrivingSchoolVehicle,
  MEB_DOC_KEYS,
  MebDocKey,
} from './driving-school.types';
import { writeAuditLog } from '../../shared/audit/audit-log-store';

type SchoolCollection =
  | 'drivingSchoolStudents'
  | 'drivingSchoolInstructors'
  | 'drivingSchoolVehicles'
  | 'drivingSchoolLessons'
  | 'drivingSchoolTerms'
  | 'drivingSchoolExams'
  | 'drivingSchoolAccounts'
  | 'drivingSchoolTransactions'
  | 'drivingSchoolSettings'
  | 'drivingSchoolStudentDocs'
  | 'drivingSchoolReminders'
  | 'drivingSchoolAuditLogs';

const MAX_DOC_BYTES = 700 * 1024;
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

  setLessonStatus(id: string, status: DrivingSchoolLesson['status']) {
    return this.update<DrivingSchoolLesson>('drivingSchoolLessons', id, { status });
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
            };
          })
        : [];

    const account = await this.create<DrivingSchoolAccount>('drivingSchoolAccounts', {
      studentId: dto.studentId ?? '',
      studentName: dto.studentName,
      licenseClass: dto.licenseClass,
      totalAmount: dto.totalAmount,
      downPayment: dto.downPayment,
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
      i.id === installmentId ? { ...i, status: 'paid' as const, paidAt, method } : i,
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
    if (sizeBytes <= 0 || sizeBytes > MAX_DOC_BYTES) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'Dosya boyutu en fazla 700 KB olabilir.');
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
      return { ...data, dataBase64: bytes };
    }
    return data;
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
