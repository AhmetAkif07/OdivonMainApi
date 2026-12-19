import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
} from 'class-validator';
import {
  DrivingSchoolManeuverKey,
  DrivingSchoolManeuverRating,
  DrivingSchoolPaymentMethod,
  DrivingSchoolPracticeQuizMode,
  DrivingSchoolQuestionCategory,
  DrivingSchoolReminderCategory,
  DrivingSchoolReminderChannel,
  DrivingSchoolStaffMember,
  DrivingSchoolTheorySubjectKey,
} from './driving-school.types';

export class ListDrivingSchoolQueryDto {
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @IsString() cursor?: string;
}

export class ScheduleQueryDto {
  @IsISO8601() from!: string;
  @IsISO8601() to!: string;
}

export class CreateStudentDto {
  @IsString() @MinLength(2) fullName!: string;
  @IsEmail() email!: string;
  @IsString() @MinLength(7) phone!: string;
  @IsString() licenseClass!: string;
  @IsOptional() @IsIn(['active', 'graduated', 'frozen', 'cancelled']) status?: 'active' | 'graduated' | 'frozen' | 'cancelled';
  @IsOptional() @IsInt() @Min(0) documentCount?: number;
  @IsOptional() @IsString() tcNo?: string;
  @IsOptional() @IsString() termId?: string;
  @IsOptional() @IsIn(['manual', 'auto']) transmission?: 'manual' | 'auto';
  @IsOptional() @IsString() bloodGroup?: string;
  @IsOptional() @IsObject() docs?: Record<string, boolean>;
  @IsOptional() @IsNumber() @Min(0) theoryCompletedHours?: number;
  @IsOptional() @IsNumber() @Min(0) practicalCompletedHours?: number;
  @IsOptional() @IsInt() @Min(0) @Max(4) eExamAttempts?: number;
  @IsOptional() @IsBoolean() eExamPassed?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(8) drivingExamAttempts?: number;
  @IsOptional() @IsBoolean() drivingExamPassed?: boolean;
  @IsOptional() @IsNumber() @Min(0) contractAmount?: number;
  @IsOptional() @IsString() notes?: string;
}

export class UpdateStudentDto {
  @IsOptional() @IsString() @MinLength(2) fullName?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsString() licenseClass?: string;
  @IsOptional() @IsIn(['active', 'graduated', 'frozen', 'cancelled']) status?: 'active' | 'graduated' | 'frozen' | 'cancelled';
  @IsOptional() @IsInt() @Min(0) documentCount?: number;
  @IsOptional() @IsString() tcNo?: string;
  @IsOptional() @IsString() termId?: string;
  @IsOptional() @IsIn(['manual', 'auto']) transmission?: 'manual' | 'auto';
  @IsOptional() @IsString() bloodGroup?: string;
  @IsOptional() @IsObject() docs?: Record<string, boolean>;
  @IsOptional() @IsNumber() @Min(0) theoryCompletedHours?: number;
  @IsOptional() @IsNumber() @Min(0) practicalCompletedHours?: number;
  @IsOptional() @IsInt() @Min(0) @Max(4) eExamAttempts?: number;
  @IsOptional() @IsBoolean() eExamPassed?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(8) drivingExamAttempts?: number;
  @IsOptional() @IsBoolean() drivingExamPassed?: boolean;
  @IsOptional() @IsNumber() @Min(0) contractAmount?: number;
  @IsOptional() @IsString() notes?: string;
}

export class CreateInstructorDto {
  @IsString() @MinLength(2) fullName!: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() phone?: string;
  @IsString() @MinLength(2) certificateNumber!: string;
  @IsArray() @IsString({ each: true }) licenseClasses!: string[];
  @IsOptional() @IsIn(['active', 'leave', 'inactive']) status?: 'active' | 'leave' | 'inactive';
  @IsOptional() @IsNumber() @Min(0) hourlyRate?: number;
  @IsOptional() @IsInt() @Min(1) @Max(60) maxWeeklyHours?: number;
  @IsOptional() @IsIn(['direksiyon', 'teorik', 'ikisi']) specialization?: 'direksiyon' | 'teorik' | 'ikisi';
}

export class UpdateInstructorDto {
  @IsOptional() @IsString() fullName?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsString() certificateNumber?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) licenseClasses?: string[];
  @IsOptional() @IsIn(['active', 'leave', 'inactive']) status?: 'active' | 'leave' | 'inactive';
  @IsOptional() @IsNumber() @Min(0) hourlyRate?: number;
  @IsOptional() @IsInt() @Min(1) @Max(60) maxWeeklyHours?: number;
  @IsOptional() @IsIn(['direksiyon', 'teorik', 'ikisi']) specialization?: 'direksiyon' | 'teorik' | 'ikisi';
}

export class CreateVehicleDto {
  @IsString() @MinLength(5) plate!: string;
  @IsString() brand!: string;
  @IsString() model!: string;
  @IsInt() @Min(1980) @Max(2100) year!: number;
  @IsString() licenseClass!: string;
  @IsOptional() @IsIn(['available', 'lesson', 'maintenance', 'inactive']) status?: 'available' | 'lesson' | 'maintenance' | 'inactive';
  @IsOptional() @IsISO8601() inspectionDate?: string;
  @IsOptional() @IsISO8601() insuranceDate?: string;
  @IsOptional() @IsIn(['manual', 'auto']) transmission?: 'manual' | 'auto';
  @IsOptional() @IsIn(['benzin', 'dizel', 'lpg', 'elektrik', 'hibrit']) fuelType?: 'benzin' | 'dizel' | 'lpg' | 'elektrik' | 'hibrit';
  @IsOptional() @IsBoolean() dualPedalApproved?: boolean;
  @IsOptional() @IsString() kaskoDate?: string;
  @IsOptional() @IsNumber() @Min(0) odometerKm?: number;
  @IsOptional() @IsString() lastMaintenanceDate?: string;
}

export class UpdateVehicleDto {
  @IsOptional() @IsString() plate?: string;
  @IsOptional() @IsString() brand?: string;
  @IsOptional() @IsString() model?: string;
  @IsOptional() @IsInt() @Min(1980) @Max(2100) year?: number;
  @IsOptional() @IsString() licenseClass?: string;
  @IsOptional() @IsIn(['available', 'lesson', 'maintenance', 'inactive']) status?: 'available' | 'lesson' | 'maintenance' | 'inactive';
  @IsOptional() @IsISO8601() inspectionDate?: string;
  @IsOptional() @IsISO8601() insuranceDate?: string;
  @IsOptional() @IsIn(['manual', 'auto']) transmission?: 'manual' | 'auto';
  @IsOptional() @IsIn(['benzin', 'dizel', 'lpg', 'elektrik', 'hibrit']) fuelType?: 'benzin' | 'dizel' | 'lpg' | 'elektrik' | 'hibrit';
  @IsOptional() @IsBoolean() dualPedalApproved?: boolean;
  @IsOptional() @IsString() kaskoDate?: string;
  @IsOptional() @IsNumber() @Min(0) odometerKm?: number;
  @IsOptional() @IsString() lastMaintenanceDate?: string;
}

export class CreateLessonDto {
  @IsString() studentId!: string;
  @IsString() instructorId!: string;
  @IsString() vehicleId!: string;
  @IsISO8601() startsAt!: string;
  @IsISO8601() endsAt!: string;
  @IsOptional() @IsIn(['traffic', 'simulator', 'track']) lessonType?: 'traffic' | 'simulator' | 'track';
  @IsOptional() @IsString() notes?: string;
}

export class UpdateLessonDto {
  @IsOptional() @IsString() studentId?: string;
  @IsOptional() @IsString() instructorId?: string;
  @IsOptional() @IsString() vehicleId?: string;
  @IsOptional() @IsISO8601() startsAt?: string;
  @IsOptional() @IsISO8601() endsAt?: string;
  @IsOptional() @IsIn(['traffic', 'simulator', 'track']) lessonType?: 'traffic' | 'simulator' | 'track';
  @IsOptional() @IsString() studentSignatureDataUrl?: string;
  @IsOptional() @IsString() notes?: string;
}

export class LessonStatusDto {
  @IsIn(['scheduled', 'completed', 'cancelled', 'postponed']) status!: 'scheduled' | 'completed' | 'cancelled' | 'postponed';
  @IsOptional() @IsString() studentSignatureDataUrl?: string;
}

// --- MEB Terms ---
export class CreateTermDto {
  @IsString() @MinLength(2) code!: string;
  @IsString() @MinLength(2) name!: string;
  @IsString() startDate!: string;
  @IsString() endDate!: string;
  @IsInt() @Min(1) @Max(1000) quota!: number;
  @IsOptional() @IsInt() @Min(0) enrolledCount?: number;
  @IsOptional() @IsInt() @Min(0) @Max(34) theoryCompletedHours?: number;
  @IsOptional() @IsIn(['open', 'active', 'completed']) status?: 'open' | 'active' | 'completed';
  @IsOptional() @IsBoolean() mebbisSubmitted?: boolean;
  @IsOptional() @IsString() notes?: string;
}

export class UpdateTermDto {
  @IsOptional() @IsString() code?: string;
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() startDate?: string;
  @IsOptional() @IsString() endDate?: string;
  @IsOptional() @IsInt() @Min(1) @Max(1000) quota?: number;
  @IsOptional() @IsInt() @Min(0) enrolledCount?: number;
  @IsOptional() @IsInt() @Min(0) @Max(34) theoryCompletedHours?: number;
  @IsOptional() @IsIn(['open', 'active', 'completed']) status?: 'open' | 'active' | 'completed';
  @IsOptional() @IsBoolean() mebbisSubmitted?: boolean;
  @IsOptional() @IsString() notes?: string;
}

// --- MEB Exams ---
export class CreateExamDto {
  @IsIn(['e-exam', 'driving']) type!: 'e-exam' | 'driving';
  @IsString() @MinLength(2) title!: string;
  @IsString() examDate!: string;
  @IsOptional() @IsString() location?: string;
  @IsNumber() @Min(0) feeAmount!: number;
  @IsOptional() @IsString() instructorName?: string;
  @IsOptional() @IsString() vehiclePlate?: string;
}

export class UpdateExamDto {
  @IsOptional() @IsIn(['e-exam', 'driving']) type?: 'e-exam' | 'driving';
  @IsOptional() @IsString() title?: string;
  @IsOptional() @IsString() examDate?: string;
  @IsOptional() @IsString() location?: string;
  @IsOptional() @IsNumber() @Min(0) feeAmount?: number;
  @IsOptional() @IsString() instructorName?: string;
  @IsOptional() @IsString() vehiclePlate?: string;
}

export class AddExamCandidateDto {
  @IsOptional() @IsString() studentId?: string;
  @IsString() @MinLength(2) studentName!: string;
  @IsString() licenseClass!: string;
  @IsInt() @Min(1) @Max(8) attemptNumber!: number;
  @IsNumber() @Min(0) feeAmount!: number;
  @IsOptional() @IsBoolean() feePaid?: boolean;
  @IsOptional() @IsIn(['pending', 'passed', 'failed', 'absent']) outcome?: 'pending' | 'passed' | 'failed' | 'absent';
  @IsOptional() @IsNumber() @Min(0) @Max(100) score?: number;
}

export class UpdateExamCandidateDto {
  @IsOptional() @IsInt() @Min(1) @Max(8) attemptNumber?: number;
  @IsOptional() @IsBoolean() feePaid?: boolean;
  @IsOptional() @IsIn(['pending', 'passed', 'failed', 'absent']) outcome?: 'pending' | 'passed' | 'failed' | 'absent';
  @IsOptional() @IsNumber() @Min(0) @Max(100) score?: number;
}

// --- Finance: Student Accounts & Cash Ledger ---
export class CreateAccountDto {
  @IsOptional() @IsString() studentId?: string;
  @IsString() @MinLength(2) studentName!: string;
  @IsString() licenseClass!: string;
  @IsNumber() @Min(1) totalAmount!: number;
  @IsNumber() @Min(0) downPayment!: number;
  @IsInt() @Min(1) @Max(18) installmentCount!: number;
  @IsString() firstDueDate!: string;
  @IsOptional() @IsIn(['cash', 'card', 'transfer', 'paytr']) downPaymentMethod?: DrivingSchoolPaymentMethod;
  @IsOptional() @IsString() debtorTcNo?: string;
  @IsOptional() @IsString() debtorAddress?: string;
  @IsOptional() @IsString() guarantorName?: string;
  @IsOptional() @IsString() guarantorTcNo?: string;
  @IsOptional() @IsString() guarantorPhone?: string;
  @IsOptional() @IsString() guarantorAddress?: string;
}

export class PayInstallmentDto {
  @IsIn(['cash', 'card', 'transfer', 'paytr']) method!: DrivingSchoolPaymentMethod;
}

export class UpdateInstallmentMetaDto {
  @IsOptional() @IsIn(['portfolio', 'bank', 'collected', 'protest', 'lawyer']) noteStatus?: 'portfolio' | 'bank' | 'collected' | 'protest' | 'lawyer';
  @IsOptional() @IsIn(['pending', 'issued']) invoiceStatus?: 'pending' | 'issued';
  @IsOptional() @IsString() invoiceNo?: string;
  @IsOptional() @IsString() dueDate?: string;
}

export class AddAccountInstallmentDto {
  @IsString() dueDate!: string;
  @IsNumber() @Min(1) amount!: number;
  @IsOptional() @IsString() noteNo?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(100) vatRate?: number;
}

export class IssueInstallmentInvoiceDto {
  @IsOptional() @IsNumber() @Min(0) @Max(100) vatRate?: number;
  @IsOptional() @IsString() description?: string;
}

export class CreateTransactionDto {
  @IsIn(['income', 'expense']) type!: 'income' | 'expense';
  @IsString() @MinLength(2) category!: string;
  @IsString() @MinLength(2) description!: string;
  @IsNumber() @Min(1) amount!: number;
  @IsIn(['cash', 'card', 'transfer', 'paytr']) method!: DrivingSchoolPaymentMethod;
  @IsString() date!: string;
  @IsOptional() @IsString() studentName?: string;
}

// --- School Settings ---
export class UpdateSchoolSettingsDto {
  @IsOptional() @IsString() schoolName?: string;
  @IsOptional() @IsString() mebInstitutionCode?: string;
  @IsOptional() @IsString() city?: string;
  @IsOptional() @IsString() district?: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsString() email?: string;
  @IsOptional() @IsString() address?: string;
  @IsOptional() @IsInt() @Min(30) @Max(90) lessonDurationMinutes?: number;
  @IsOptional() @IsNumber() @Min(0) defaultEExamFee?: number;
  @IsOptional() @IsNumber() @Min(0) defaultDrivingExamFee?: number;
  @IsOptional() @IsNumber() @Min(0) defaultRetakeTrainingFee?: number;
  @IsOptional() @IsNumber() @Min(0) defaultCourseFeeB?: number;
  @IsOptional() @IsArray() staff?: DrivingSchoolStaffMember[];
  @IsOptional() @IsBoolean() autoRemindersEnabled?: boolean;
  @IsOptional() @IsArray() @IsString({ each: true }) autoReminderChannels?: ('email' | 'sms')[];
  @IsOptional() @IsIn(['none', 'netgsm', 'iletimerkezi']) smsProvider?: 'none' | 'netgsm' | 'iletimerkezi';
  @IsOptional() @IsString() smsHeader?: string;
  // Enterprise V2: e-Fatura / e-Arşiv
  @IsOptional() @IsIn(['none', 'gib_portal', 'uyumsoft', 'parasut', 'bizimhesap']) eInvoiceProvider?: 'none' | 'gib_portal' | 'uyumsoft' | 'parasut' | 'bizimhesap';
  @IsOptional() @IsString() eInvoiceTaxOffice?: string;
  @IsOptional() @IsString() eInvoiceTaxNumber?: string;
  @IsOptional() @IsString() eInvoiceSeries?: string;
  @IsOptional() @IsString() eInvoiceApiUser?: string;
  @IsOptional() @IsString() eInvoiceApiKey?: string;
  // Enterprise V2: Kursiyer Online Taksit Ödeme (Kurum Sanal POS)
  @IsOptional() @IsBoolean() onlinePaymentEnabled?: boolean;
  @IsOptional() @IsIn(['none', 'paytr']) onlinePaymentProvider?: 'none' | 'paytr';
  @IsOptional() @IsString() onlinePaymentMerchantId?: string;
  @IsOptional() @IsString() onlinePaymentMerchantKey?: string;
  @IsOptional() @IsString() onlinePaymentMerchantSalt?: string;
  @IsOptional() @IsBoolean() onlinePaymentTestMode?: boolean;
  // Enterprise V2: Resmî WhatsApp Business Cloud API (WABA)
  @IsOptional() @IsIn(['link_only', 'meta_cloud']) whatsappProvider?: 'link_only' | 'meta_cloud';
  @IsOptional() @IsString() whatsappPhoneNumberId?: string;
  @IsOptional() @IsString() whatsappAccessToken?: string;
}

// --- Bulk Student CSV/Excel Import ---
export class BulkImportStudentsDto {
  @IsArray()
  students!: Array<{
    fullName: string;
    email?: string;
    phone?: string;
    licenseClass?: string;
    tcNo?: string;
    termId?: string;
    transmission?: 'manual' | 'auto';
    bloodGroup?: string;
    contractAmount?: number;
    notes?: string;
  }>;
}

// --- Public Demo / Contact Request ---
export class CreateDemoRequestDto {
  @IsString() @MinLength(2) schoolName!: string;
  @IsString() @MinLength(2) contactName!: string;
  @IsEmail() email!: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsString() note?: string;
  @IsOptional() @IsString() lang?: string;
}

// --- Real RBAC Staff Invite & Management ---
export class InviteDrivingSchoolStaffDto {
  @IsString() @MinLength(2) displayName!: string;
  @IsEmail() email!: string;
  @IsIn(['course_admin', 'staff', 'instructor']) role!: 'course_admin' | 'staff' | 'instructor';
}

export class UpdateDrivingSchoolStaffDto {
  @IsOptional() @IsString() @MinLength(2) displayName?: string;
  @IsOptional() @IsIn(['course_admin', 'staff', 'instructor']) role?: 'course_admin' | 'staff' | 'instructor';
  @IsOptional() @IsIn(['active', 'inactive']) status?: 'active' | 'inactive';
}

// --- Student MEB Document File Upload ---
export class UploadStudentDocDto {
  @IsString() @MinLength(1) fileName!: string;
  @IsIn(['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
  mimeType!: 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp';
  @IsString() @MinLength(8) dataBase64!: string;
}

// --- Reminders Dispatch ---
export class SendReminderDto {
  @IsIn(['email', 'whatsapp', 'sms']) channel!: DrivingSchoolReminderChannel;
  @IsIn(['lesson', 'installment', 'exam', 'missing_docs', 'vehicle_due']) category!: DrivingSchoolReminderCategory;
  @IsString() @MinLength(2) recipientName!: string;
  @IsOptional() @IsString() recipientEmail?: string;
  @IsOptional() @IsString() recipientPhone?: string;
  @IsString() @MinLength(2) subject!: string;
  @IsString() @MinLength(5) message!: string;
  @IsOptional() @IsString() targetId?: string;
}

// --- Fleet Fuel & Maintenance Expenses ---
export class CreateVehicleExpenseDto {
  @IsString() vehicleId!: string;
  @IsIn(['fuel', 'maintenance', 'insurance', 'inspection', 'other']) type!: 'fuel' | 'maintenance' | 'insurance' | 'inspection' | 'other';
  @IsNumber() @Min(1) amount!: number;
  @IsOptional() @IsNumber() @Min(0) liters?: number;
  @IsOptional() @IsNumber() @Min(0) odometerKm?: number;
  @IsString() date!: string;
  @IsOptional() @IsString() notes?: string;
}

// --- Lead CRM & Public Online Pre-Registration ---
export class CreateLeadDto {
  @IsString() @MinLength(2) fullName!: string;
  @IsString() @MinLength(7) phone!: string;
  @IsOptional() @IsString() email?: string;
  @IsOptional() @IsString() licenseClass?: string;
  @IsOptional() @IsIn(['manual', 'auto']) transmission?: 'manual' | 'auto';
  @IsOptional() @IsString() preferredTerm?: string;
  @IsOptional() @IsString() source?: string;
  @IsOptional() @IsString() notes?: string;
}

export class UpdateLeadDto {
  @IsOptional() @IsString() fullName?: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsString() email?: string;
  @IsOptional() @IsString() licenseClass?: string;
  @IsOptional() @IsIn(['manual', 'auto']) transmission?: 'manual' | 'auto';
  @IsOptional() @IsString() preferredTerm?: string;
  @IsOptional() @IsIn(['new', 'contacted', 'followup', 'converted', 'lost']) status?: 'new' | 'contacted' | 'followup' | 'converted' | 'lost';
  @IsOptional() @IsString() notes?: string;
}

export class PublicPreRegisterDto {
  @IsString() @MinLength(4) schoolCode!: string;
  @IsString() @MinLength(2) fullName!: string;
  @IsString() @MinLength(7) phone!: string;
  @IsOptional() @IsString() email?: string;
  @IsOptional() @IsString() licenseClass?: string;
  @IsOptional() @IsIn(['manual', 'auto']) transmission?: 'manual' | 'auto';
  @IsOptional() @IsString() preferredTerm?: string;
  @IsOptional() @IsString() notes?: string;
}

export class SubmitPracticeAttemptDto {
  @IsNumber() @Min(0) @Max(100) score!: number;
  @IsInt() @Min(0) correctCount!: number;
  @IsInt() @Min(1) totalCount!: number;
  @IsOptional() @IsIn(['meb_50', 'quick_15', 'category', 'wrong_review']) mode?: DrivingSchoolPracticeQuizMode;
  @IsOptional() @IsInt() @Min(0) durationSeconds?: number;
  @IsOptional() @IsArray() @IsString({ each: true }) wrongQuestionIds?: string[];
  @IsOptional() @IsObject() categoryBreakdown?: Record<string, { correct: number; total: number }>;
}

const MEB_QUESTION_CATEGORIES: readonly DrivingSchoolQuestionCategory[] = [
  'Trafik ve Çevre',
  'İlk Yardım',
  'Araç Tekniği (Motor)',
  'Trafik Adabı',
];

// --- Practice Question Bank (DB-backed) ---
export class ListPracticeQuestionsQueryDto {
  @IsOptional() @IsString() category?: string;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsIn(['meb_50', 'quick_15', 'category', 'wrong_review']) mode?: DrivingSchoolPracticeQuizMode;
}

export class CreatePracticeQuestionDto {
  @IsIn(MEB_QUESTION_CATEGORIES) category!: DrivingSchoolQuestionCategory;
  @IsString() @MinLength(5) prompt!: string;
  @IsOptional() @IsString() imageUrl?: string | null;
  @IsOptional() @IsString() videoUrl?: string | null;
  @IsArray() @ArrayMinSize(4) @ArrayMaxSize(4) @IsString({ each: true }) options!: [string, string, string, string];
  @IsInt() @Min(0) @Max(3) answerIndex!: 0 | 1 | 2 | 3;
  @IsOptional() @IsString() explanation?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class UpdatePracticeQuestionDto {
  @IsOptional() @IsIn(MEB_QUESTION_CATEGORIES) category?: DrivingSchoolQuestionCategory;
  @IsOptional() @IsString() @MinLength(5) prompt?: string;
  @IsOptional() @IsString() imageUrl?: string | null;
  @IsOptional() @IsString() videoUrl?: string | null;
  @IsOptional() @IsArray() @ArrayMinSize(4) @ArrayMaxSize(4) @IsString({ each: true }) options?: [string, string, string, string];
  @IsOptional() @IsInt() @Min(0) @Max(3) answerIndex?: 0 | 1 | 2 | 3;
  @IsOptional() @IsString() explanation?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

// --- 34-Hour MEB Theory Class Schedule & Attendance ---
export class CreateTheorySessionDto {
  @IsOptional() @IsString() termId?: string;
  @IsIn(['traffic', 'firstAid', 'engine', 'etiquette']) subject!: DrivingSchoolTheorySubjectKey;
  @IsString() @MinLength(2) title!: string;
  @IsOptional() @IsString() instructorName?: string;
  @IsOptional() @IsString() classroom?: string;
  @IsString() date!: string;
  @IsOptional() @IsString() startTime?: string;
  @IsNumber() @Min(1) @Max(12) hours!: number;
  @IsOptional() @IsArray() @IsString({ each: true }) attendeeIds?: string[];
  @IsOptional() @IsString() notes?: string;
}

export class UpdateTheorySessionDto {
  @IsOptional() @IsString() termId?: string;
  @IsOptional() @IsIn(['traffic', 'firstAid', 'engine', 'etiquette']) subject?: DrivingSchoolTheorySubjectKey;
  @IsOptional() @IsString() @MinLength(2) title?: string;
  @IsOptional() @IsString() instructorName?: string;
  @IsOptional() @IsString() classroom?: string;
  @IsOptional() @IsString() date?: string;
  @IsOptional() @IsString() startTime?: string;
  @IsOptional() @IsNumber() @Min(1) @Max(12) hours?: number;
  @IsOptional() @IsArray() @IsString({ each: true }) attendeeIds?: string[];
  @IsOptional() @IsString() notes?: string;
}

export class UpdateTheoryAttendanceDto {
  @IsArray() @IsString({ each: true }) attendeeIds!: string[];
}

// --- MEB Ek-2 Driving Maneuver Evaluation Scorecard ---
export class CreateDrivingEvaluationDto {
  @IsString() @MinLength(1) studentId!: string;
  @IsString() @MinLength(2) studentName!: string;
  @IsOptional() @IsString() licenseClass?: string;
  @IsOptional() @IsString() instructorName?: string;
  @IsOptional() @IsString() vehiclePlate?: string;
  @IsString() date!: string;
  @IsInt() @Min(1) @Max(50) lessonNo!: number;
  @IsObject() ratings!: Record<DrivingSchoolManeuverKey, DrivingSchoolManeuverRating>;
  @IsBoolean() examReady!: boolean;
  @IsOptional() @IsString() notes?: string;
}

export class UpdateDrivingEvaluationDto {
  @IsOptional() @IsString() studentId?: string;
  @IsOptional() @IsString() studentName?: string;
  @IsOptional() @IsString() licenseClass?: string;
  @IsOptional() @IsString() instructorName?: string;
  @IsOptional() @IsString() vehiclePlate?: string;
  @IsOptional() @IsString() date?: string;
  @IsOptional() @IsInt() @Min(1) @Max(50) lessonNo?: number;
  @IsOptional() @IsObject() ratings?: Record<DrivingSchoolManeuverKey, DrivingSchoolManeuverRating>;
  @IsOptional() @IsBoolean() examReady?: boolean;
  @IsOptional() @IsString() notes?: string;
}

// --- Multi-Branch Management ---
export class CreateBranchDto {
  @IsString() @MinLength(2) name!: string;
  @IsString() @MinLength(2) city!: string;
  @IsOptional() @IsString() district?: string;
  @IsOptional() @IsString() mebCode?: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsBoolean() isMain?: boolean;
}

export class UpdateBranchDto {
  @IsOptional() @IsString() @MinLength(2) name?: string;
  @IsOptional() @IsString() @MinLength(2) city?: string;
  @IsOptional() @IsString() district?: string;
  @IsOptional() @IsString() mebCode?: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsBoolean() isMain?: boolean;
}
