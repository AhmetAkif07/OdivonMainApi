import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Body, Controller, Get, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { tenantCollectionPath } from '../../shared/firebase/firestore-path';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { ListPracticeQuestionsQueryDto, SubmitPracticeAttemptDto } from './driving-school.dto';
import {
  DrivingSchoolAccount,
  DrivingSchoolExam,
  DrivingSchoolLesson,
  DrivingSchoolPracticeAttempt,
  DrivingSchoolPracticeQuestion,
  DrivingSchoolSettings,
  DrivingSchoolStudent,
  DrivingSchoolTerm,
  MEB_DOC_KEYS,
} from './driving-school.types';
import { DS_GLOBAL_PRACTICE_QUESTIONS } from './driving-school.service';

export const DS_PORTAL_TOKENS = 'drivingSchoolPortalTokens';
export const DS_PORTAL_PAYMENTS = 'drivingSchoolPortalPayments';

function portalBaseUrl(): string {
  return (process.env.APP_URL_DRIVINGSCHOOL?.trim() || 'https://driving.odivon.com').replace(/\/+$/, '');
}

/**
 * Zero-friction Student Self-Service Portal backed by revocable high-entropy tokens.
 * The school shares `https://driving.odivon.com/portal?t=<token>` over WhatsApp/SMS;
 * the student immediately sees ONLY their own MEB documents, lessons, exams and installments.
 */
@Injectable()
export class DrivingSchoolPortalService {
  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenant: TenantContext,
  ) {}

  async issueLink(studentId: string): Promise<{ token: string; url: string }> {
    const tenantId = this.tenant.getTenantId();
    const studentRef = this.firebase.db.collection(tenantCollectionPath(tenantId, 'drivingSchoolStudents')).doc(studentId);
    const snap = await studentRef.get();
    const student = snap.data() as (DrivingSchoolStudent & { portalToken?: string }) | undefined;
    if (!snap.exists || !student || student.deletedAt) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Kursiyer bulunamadı.');
    }

    let token = student.portalToken;
    if (!token) {
      token = randomBytes(24).toString('base64url');
      const now = new Date().toISOString();
      await Promise.all([
        studentRef.update({ portalToken: token, updatedAt: now }),
        this.firebase.db.collection(DS_PORTAL_TOKENS).doc(token).set({ token, tenantId, studentId, createdAt: now }),
      ]);
    }
    return { token, url: `${portalBaseUrl()}/portal?t=${encodeURIComponent(token)}` };
  }

  async revokeLink(studentId: string): Promise<{ revoked: boolean }> {
    const tenantId = this.tenant.getTenantId();
    const studentRef = this.firebase.db.collection(tenantCollectionPath(tenantId, 'drivingSchoolStudents')).doc(studentId);
    const snap = await studentRef.get();
    const student = snap.data() as (DrivingSchoolStudent & { portalToken?: string }) | undefined;
    if (!snap.exists || !student || student.deletedAt) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Kursiyer bulunamadı.');
    }
    if (student.portalToken) {
      await this.firebase.db.collection(DS_PORTAL_TOKENS).doc(student.portalToken).delete().catch(() => undefined);
      await studentRef.update({ portalToken: '', updatedAt: new Date().toISOString() });
    }
    return { revoked: true };
  }

  async viewByToken(rawToken: string) {
    const token = (rawToken ?? '').trim();
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Geçersiz kursiyer portal bağlantısı.');
    }
    const indexSnap = await this.firebase.db.collection(DS_PORTAL_TOKENS).doc(token).get();
    const entry = indexSnap.data() as { tenantId: string; studentId: string } | undefined;
    if (!indexSnap.exists || !entry?.tenantId || !entry?.studentId) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Portal bağlantısı bulunamadı veya iptal edildi.');
    }

    const { tenantId, studentId } = entry;
    const col = (name: string) => this.firebase.db.collection(tenantCollectionPath(tenantId, name));
    const [studentSnap, settingsSnap, lessonsSnap, examsSnap, accountsSnap, termsSnap] = await Promise.all([
      col('drivingSchoolStudents').doc(studentId).get(),
      col('drivingSchoolSettings').doc('default').get(),
      col('drivingSchoolLessons').limit(200).get(),
      col('drivingSchoolExams').limit(100).get(),
      col('drivingSchoolAccounts').limit(100).get(),
      col('drivingSchoolTerms').limit(50).get(),
    ]);

    const student = studentSnap.data() as DrivingSchoolStudent | undefined;
    if (!studentSnap.exists || !student || student.deletedAt) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Kursiyer kaydı bulunamadı.');
    }

    const settings = (settingsSnap.data() as Partial<DrivingSchoolSettings> | undefined) ?? {};
    const terms = termsSnap.docs.map((d) => d.data() as DrivingSchoolTerm).filter((t) => !t.deletedAt);
    const termName = terms.find((t) => t.id === student.termId)?.name ?? '';

    const lessons = lessonsSnap.docs
      .map((d) => d.data() as DrivingSchoolLesson)
      .filter((l) => !l.deletedAt && l.studentId === studentId)
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
      .map((l) => ({
        id: l.id,
        startsAt: l.startsAt,
        endsAt: l.endsAt,
        instructorName: l.instructorName,
        vehiclePlate: l.vehiclePlate,
        status: l.status,
      }));

    const exams = examsSnap.docs
      .map((d) => d.data() as DrivingSchoolExam)
      .filter((e) => !e.deletedAt)
      .flatMap((e) =>
        (e.candidates ?? [])
          .filter((c) => c.studentId === studentId || c.studentName.toLocaleLowerCase('tr') === student.fullName.toLocaleLowerCase('tr'))
          .map((c) => ({
            examId: e.id,
            type: e.type,
            title: e.title,
            examDate: e.examDate,
            location: e.location,
            attemptNumber: c.attemptNumber,
            feeAmount: c.feeAmount,
            feePaid: c.feePaid,
            outcome: c.outcome,
            score: c.score,
          })),
      );

    const account = accountsSnap.docs
      .map((d) => d.data() as DrivingSchoolAccount)
      .filter((a) => !a.deletedAt)
      .find((a) => a.studentId === studentId || a.studentName.toLocaleLowerCase('tr') === student.fullName.toLocaleLowerCase('tr'));

    const docs = MEB_DOC_KEYS.map((key) => ({
      key,
      completed: Boolean(student.docs?.[key]),
      fileName: student.docFiles?.[key]?.fileName ?? null,
    }));

    return {
      school: {
        name: settings.schoolName || 'Odivon Sürücü Kursu',
        mebInstitutionCode: settings.mebInstitutionCode || '',
        phone: settings.phone || '',
        city: settings.city || '',
        district: settings.district || '',
        address: settings.address || '',
        onlinePaymentEnabled: Boolean(
          settings.onlinePaymentEnabled &&
            settings.onlinePaymentProvider === 'paytr' &&
            settings.onlinePaymentMerchantId &&
            settings.onlinePaymentMerchantKey &&
            settings.onlinePaymentMerchantSalt,
        ),
      },
      student: {
        fullName: student.fullName,
        licenseClass: student.licenseClass,
        transmission: student.transmission ?? 'manual',
        status: student.status,
        termName,
        theoryCompletedHours: student.theoryCompletedHours ?? 0,
        practicalCompletedHours: student.practicalCompletedHours ?? 0,
        eExamAttempts: student.eExamAttempts ?? 0,
        eExamPassed: Boolean(student.eExamPassed),
        drivingExamAttempts: student.drivingExamAttempts ?? 0,
        drivingExamPassed: Boolean(student.drivingExamPassed),
      },
      practiceScores: student.practiceScores ?? [],
      docs,
      lessons,
      exams,
      account: account
        ? {
            totalAmount: account.totalAmount,
            downPayment: account.downPayment,
            installments: account.installments,
          }
        : null,
    };
  }

  async getPracticeQuestionsByToken(rawToken: string, query?: ListPracticeQuestionsQueryDto): Promise<DrivingSchoolPracticeQuestion[]> {
    const token = (rawToken ?? '').trim();
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Geçersiz kursiyer portal bağlantısı.');
    }
    const indexSnap = await this.firebase.db.collection(DS_PORTAL_TOKENS).doc(token).get();
    const entry = indexSnap.data() as { tenantId: string; studentId: string } | undefined;
    if (!indexSnap.exists || !entry?.tenantId || !entry?.studentId) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Portal bağlantısı bulunamadı.');
    }

    const [tenantSnap, globalSnap] = await Promise.all([
      this.firebase.db.collection(tenantCollectionPath(entry.tenantId, 'drivingSchoolPracticeQuestions')).limit(500).get(),
      this.firebase.db.collection(DS_GLOBAL_PRACTICE_QUESTIONS).limit(500).get().catch(() => null),
    ]);

    const tenantItems = tenantSnap.docs
      .map((d) => ({ ...(d.data() as DrivingSchoolPracticeQuestion), id: d.id, scope: 'tenant' as const }))
      .filter((q) => !q.deletedAt && q.active !== false);
    const globalItems = (globalSnap?.docs ?? [])
      .map((d) => ({ ...(d.data() as DrivingSchoolPracticeQuestion), id: d.id, scope: 'global' as const }))
      .filter((q) => !q.deletedAt && q.active !== false);

    const category = query?.category?.trim() ?? '';
    return [...tenantItems, ...globalItems]
      .filter((q) => !category || q.category === category)
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  }

  async recordPracticeAttempt(rawToken: string, dto: SubmitPracticeAttemptDto) {
    const token = (rawToken ?? '').trim();
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Geçersiz kursiyer portal bağlantısı.');
    }
    const indexSnap = await this.firebase.db.collection(DS_PORTAL_TOKENS).doc(token).get();
    const entry = indexSnap.data() as { tenantId: string; studentId: string } | undefined;
    if (!indexSnap.exists || !entry?.tenantId || !entry?.studentId) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Portal bağlantısı bulunamadı.');
    }
    const studentRef = this.firebase.db
      .collection(tenantCollectionPath(entry.tenantId, 'drivingSchoolStudents'))
      .doc(entry.studentId);
    const snap = await studentRef.get();
    const student = snap.data() as DrivingSchoolStudent | undefined;
    if (!snap.exists || !student || student.deletedAt) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Kursiyer bulunamadı.');
    }

    const attempt: DrivingSchoolPracticeAttempt = {
      id: randomUUID(),
      takenAt: new Date().toISOString(),
      score: Math.round(dto.score),
      correctCount: dto.correctCount,
      totalCount: dto.totalCount,
      passed: dto.score >= 70,
      ...(dto.mode ? { mode: dto.mode } : {}),
      ...(dto.durationSeconds !== undefined ? { durationSeconds: dto.durationSeconds } : {}),
      ...(dto.wrongQuestionIds?.length ? { wrongQuestionIds: dto.wrongQuestionIds.slice(0, 100) } : {}),
      ...(dto.categoryBreakdown ? { categoryBreakdown: dto.categoryBreakdown } : {}),
    };
    const nextScores = [attempt, ...(student.practiceScores ?? [])].slice(0, 20);
    await studentRef.update({ practiceScores: nextScores, updatedAt: attempt.takenAt });
    return { attempt, practiceScores: nextScores };
  }

  /** Creates a PayTR 3D Secure iFrame checkout session for an unpaid student installment using the school's own PayTR keys. */
  async createInstallmentCheckout(rawToken: string, installmentId: string, userIp: string) {
    const token = (rawToken ?? '').trim();
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Geçersiz kursiyer portal bağlantısı.');
    }
    const indexSnap = await this.firebase.db.collection(DS_PORTAL_TOKENS).doc(token).get();
    const entry = indexSnap.data() as { tenantId: string; studentId: string } | undefined;
    if (!indexSnap.exists || !entry?.tenantId || !entry?.studentId) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Portal bağlantısı bulunamadı.');
    }
    const { tenantId, studentId } = entry;
    const col = (name: string) => this.firebase.db.collection(tenantCollectionPath(tenantId, name));
    const [studentSnap, settingsSnap, accountsSnap] = await Promise.all([
      col('drivingSchoolStudents').doc(studentId).get(),
      col('drivingSchoolSettings').doc('default').get(),
      col('drivingSchoolAccounts').limit(100).get(),
    ]);
    const student = studentSnap.data() as DrivingSchoolStudent | undefined;
    if (!studentSnap.exists || !student || student.deletedAt) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Kursiyer bulunamadı.');
    }
    const settings = (settingsSnap.data() as Partial<DrivingSchoolSettings> | undefined) ?? {};
    const merchantId = settings.onlinePaymentMerchantId?.trim() ?? '';
    const merchantKey = settings.onlinePaymentMerchantKey?.trim() ?? '';
    const merchantSalt = settings.onlinePaymentMerchantSalt?.trim() ?? '';
    if (!settings.onlinePaymentEnabled || settings.onlinePaymentProvider !== 'paytr' || !merchantId || !merchantKey || !merchantSalt) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'Kurum online taksit ödeme (PayTR) henüz yapılandırılmamış.');
    }

    const account = accountsSnap.docs
      .map((d) => d.data() as DrivingSchoolAccount)
      .filter((a) => !a.deletedAt)
      .find((a) => a.studentId === studentId || a.studentName.toLocaleLowerCase('tr') === student.fullName.toLocaleLowerCase('tr'));
    const installment = account?.installments?.find((i) => i.id === installmentId);
    if (!account || !installment) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Ödenecek taksit bulunamadı.');
    }
    if (installment.status === 'paid') {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'Bu taksit zaten ödenmiş.');
    }

    const amountKurus = Math.round(installment.amount * 100);
    const merchantOid = `ds${Date.now()}${randomBytes(4).toString('hex')}`;
    const basketJson = JSON.stringify([[`${account.licenseClass} Sınıfı ${installment.installmentNo}. Taksit`, installment.amount.toFixed(2), 1]]);
    const userBasket = Buffer.from(basketJson, 'utf8').toString('base64');
    const email = student.email || settings.email || 'kursiyer@odivon.com';
    const noInstallment = '0';
    const maxInstallment = '0';
    const currency = 'TL';
    const testMode = settings.onlinePaymentTestMode ? '1' : '0';

    const hashStr = `${merchantId}${userIp}${merchantOid}${email}${amountKurus}${userBasket}${noInstallment}${maxInstallment}${currency}${testMode}`;
    const paytrToken = createHmac('sha256', merchantKey).update(hashStr + merchantSalt).digest('base64');

    const okUrl = `${portalBaseUrl()}/portal?t=${encodeURIComponent(token)}&paid=1`;
    const failUrl = `${portalBaseUrl()}/portal?t=${encodeURIComponent(token)}&paid=0`;
    const form = new URLSearchParams({
      merchant_id: merchantId,
      user_ip: userIp,
      merchant_oid: merchantOid,
      email,
      payment_amount: String(amountKurus),
      paytr_token: paytrToken,
      user_basket: userBasket,
      debug_on: testMode,
      no_installment: noInstallment,
      max_installment: maxInstallment,
      user_name: student.fullName,
      user_address: account.debtorAddress || settings.address || settings.city || 'Türkiye',
      user_phone: student.phone || settings.phone || '05000000000',
      merchant_ok_url: okUrl,
      merchant_fail_url: failUrl,
      timeout_limit: '30',
      currency,
      test_mode: testMode,
    });

    const resp = await fetch('https://www.paytr.com/odeme/api/get-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const data = (await resp.json().catch(() => null)) as { status?: string; token?: string; reason?: string } | null;
    if (!resp.ok || data?.status !== 'success' || !data.token) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, data?.reason || 'PayTR ödeme oturumu başlatılamadı.');
    }

    await this.firebase.db.collection(DS_PORTAL_PAYMENTS).doc(merchantOid).set({
      merchantOid,
      tenantId,
      studentId,
      accountId: account.id,
      installmentId: installment.id,
      installmentNo: installment.installmentNo,
      amount: installment.amount,
      amountKurus,
      status: 'pending',
      createdAt: new Date().toISOString(),
    });

    return {
      provider: 'paytr' as const,
      merchantOid,
      iframeUrl: `https://www.paytr.com/odeme/guvenli/${data.token}`,
    };
  }

  /** PayTR server-to-server callback for student installment payments. */
  async handleInstallmentPaytrCallback(body: Record<string, string | undefined>): Promise<void> {
    const merchantOid = (body.merchant_oid ?? '').trim();
    const status = (body.status ?? '').trim();
    const totalAmount = (body.total_amount ?? '').trim();
    const hash = (body.hash ?? '').trim();
    if (!merchantOid || !hash) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'Missing PayTR callback fields.');
    }
    const payRef = this.firebase.db.collection(DS_PORTAL_PAYMENTS).doc(merchantOid);
    const paySnap = await payRef.get();
    const session = paySnap.data() as
      | { tenantId: string; accountId: string; installmentId: string; installmentNo: number; amount: number; status: string }
      | undefined;
    if (!paySnap.exists || !session) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Installment payment session not found.');
    }

    const col = (name: string) => this.firebase.db.collection(tenantCollectionPath(session.tenantId, name));
    const settingsSnap = await col('drivingSchoolSettings').doc('default').get();
    const settings = (settingsSnap.data() as Partial<DrivingSchoolSettings> | undefined) ?? {};
    const merchantKey = settings.onlinePaymentMerchantKey?.trim() ?? '';
    const merchantSalt = settings.onlinePaymentMerchantSalt?.trim() ?? '';
    const expectedHash = createHmac('sha256', merchantKey)
      .update(`${merchantOid}${merchantSalt}${status}${totalAmount}`)
      .digest('base64');
    if (hash !== expectedHash) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'PayTR hash verification failed.');
    }

    if (session.status === 'paid') return;
    const nowIso = new Date().toISOString();
    if (status !== 'success') {
      await payRef.update({ status: 'failed', updatedAt: nowIso });
      return;
    }

    const accRef = col('drivingSchoolAccounts').doc(session.accountId);
    const accSnap = await accRef.get();
    const account = accSnap.data() as DrivingSchoolAccount | undefined;
    if (accSnap.exists && account && !account.deletedAt) {
      const paidAt = nowIso.slice(0, 10);
      const nextInstallments = (account.installments ?? []).map((i) =>
        i.id === session.installmentId ? { ...i, status: 'paid' as const, paidAt, method: 'paytr' as const, noteStatus: 'collected' as const } : i,
      );
      await accRef.update({ installments: nextInstallments, updatedAt: nowIso });

      const txRef = col('drivingSchoolTransactions').doc();
      await txRef.set({
        id: txRef.id,
        tenantId: session.tenantId,
        type: 'income',
        category: 'Online Taksit (PayTR)',
        description: `${account.studentName} — ${session.installmentNo}. Taksit online kart tahsilatı`,
        amount: session.amount,
        method: 'paytr',
        date: paidAt,
        studentName: account.studentName,
        createdAt: nowIso,
        updatedAt: nowIso,
        createdBy: 'paytr-portal',
        updatedBy: 'paytr-portal',
        deletedAt: null,
      });
    }
    await payRef.update({ status: 'paid', paidAt: nowIso, updatedAt: nowIso });
  }
}

@ApiTags('driving-school-portal')
@Controller('driving-school/portal')
export class DrivingSchoolPortalController {
  constructor(private readonly portal: DrivingSchoolPortalService) {}

  @Get(':token')
  view(@Param('token') token: string) {
    return this.portal.viewByToken(token);
  }

  @Get(':token/practice/questions')
  practiceQuestions(@Param('token') token: string, @Query() q: ListPracticeQuestionsQueryDto) {
    return this.portal.getPracticeQuestionsByToken(token, q);
  }

  @Post(':token/practice-attempt')
  recordPractice(@Param('token') token: string, @Body() dto: SubmitPracticeAttemptDto) {
    return this.portal.recordPracticeAttempt(token, dto);
  }

  @Post(':token/installments/:installmentId/checkout')
  checkoutInstallment(@Param('token') token: string, @Param('installmentId') installmentId: string, @Req() req: Request) {
    const ip = req.header('cf-connecting-ip') ?? req.ip ?? '127.0.0.1';
    return this.portal.createInstallmentCheckout(token, installmentId, ip);
  }
}
