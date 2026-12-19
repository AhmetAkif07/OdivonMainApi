import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { EmailVerifiedGuard } from '../../shared/auth/email-verified.guard';
import { FirebaseAuthGuard } from '../../shared/auth/firebase-auth.guard';
import { RequireModule } from '../../shared/authorization/module.decorator';
import { ModuleGuard } from '../../shared/authorization/module.guard';
import { PermissionGuard } from '../../shared/authorization/permission.guard';
import { RequirePermission } from '../../shared/authorization/require-permission.decorator';
import { SubscriptionGuard } from '../../shared/authorization/subscription.guard';
import { TenantGuard } from '../../shared/tenancy/tenant.guard';
import {
  AddAccountInstallmentDto,
  AddExamCandidateDto,
  BulkImportStudentsDto,
  CreateAccountDto,
  CreateBranchDto,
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
  InviteDrivingSchoolStaffDto,
  IssueInstallmentInvoiceDto,
  LessonStatusDto,
  ListDrivingSchoolQueryDto,
  ListPracticeQuestionsQueryDto,
  PayInstallmentDto,
  ScheduleQueryDto,
  SendReminderDto,
  UpdateBranchDto,
  UpdateDrivingEvaluationDto,
  UpdateDrivingSchoolStaffDto,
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
  UpdateTheoryAttendanceDto,
  UpdateTheorySessionDto,
  UpdateVehicleDto,
  UploadStudentDocDto,
} from './driving-school.dto';
import { DRIVING_SCHOOL_ROLE_TEMPLATES } from './driving-school-role-templates';
import { DrivingSchoolPortalService } from './driving-school-portal.service';
import { DrivingSchoolStaffService } from './driving-school-staff.service';
import { DrivingSchoolService } from './driving-school.service';

@ApiTags('driving-school')
@ApiBearerAuth()
@RequireModule('drivingschool')
@UseGuards(FirebaseAuthGuard, TenantGuard, EmailVerifiedGuard, ModuleGuard, PermissionGuard, SubscriptionGuard)
@Controller('driving-school')
export class DrivingSchoolController {
  constructor(
    private readonly service: DrivingSchoolService,
    private readonly staffService: DrivingSchoolStaffService,
    private readonly portalService: DrivingSchoolPortalService,
  ) {}

  @Get('me') me() { return this.service.me(); }
  @Get('roles/templates') @RequirePermission('roles', 'view') roles() { return DRIVING_SCHOOL_ROLE_TEMPLATES; }
  @Get('dashboard') @RequirePermission('drivingSchoolDashboard', 'view') dashboard() { return this.service.dashboard(); }

  // Students
  @Get('students') @RequirePermission('drivingSchoolStudents', 'view') students(@Query() q: ListDrivingSchoolQueryDto) { return this.service.students(q); }
  @Post('students') @RequirePermission('drivingSchoolStudents', 'create') createStudent(@Body() d: CreateStudentDto) { return this.service.createStudent(d); }
  @Post('students/import') @RequirePermission('drivingSchoolStudents', 'create') bulkImportStudents(@Body() d: BulkImportStudentsDto) { return this.service.bulkImportStudents(d); }
  @Patch('students/:id') @RequirePermission('drivingSchoolStudents', 'update') updateStudent(@Param('id') id: string, @Body() d: UpdateStudentDto) { return this.service.updateStudent(id, d); }
  @Delete('students/:id') @RequirePermission('drivingSchoolStudents', 'delete') removeStudent(@Param('id') id: string) { return this.service.remove('drivingSchoolStudents', id); }
  @Post('students/:id/portal-link') @RequirePermission('drivingSchoolStudents', 'update') issuePortalLink(@Param('id') id: string) { return this.portalService.issueLink(id); }
  @Delete('students/:id/portal-link') @RequirePermission('drivingSchoolStudents', 'update') revokePortalLink(@Param('id') id: string) { return this.portalService.revokeLink(id); }

  // Instructors
  @Get('instructors') @RequirePermission('drivingSchoolInstructors', 'view') instructors(@Query() q: ListDrivingSchoolQueryDto) { return this.service.instructors(q); }
  @Post('instructors') @RequirePermission('drivingSchoolInstructors', 'create') createInstructor(@Body() d: CreateInstructorDto) { return this.service.createInstructor(d); }
  @Patch('instructors/:id') @RequirePermission('drivingSchoolInstructors', 'update') updateInstructor(@Param('id') id: string, @Body() d: UpdateInstructorDto) { return this.service.updateInstructor(id, d); }
  @Delete('instructors/:id') @RequirePermission('drivingSchoolInstructors', 'delete') removeInstructor(@Param('id') id: string) { return this.service.remove('drivingSchoolInstructors', id); }

  // Vehicles & Fleet Expenses
  @Get('vehicles') @RequirePermission('drivingSchoolVehicles', 'view') vehicles(@Query() q: ListDrivingSchoolQueryDto) { return this.service.vehicles(q); }
  @Post('vehicles') @RequirePermission('drivingSchoolVehicles', 'create') createVehicle(@Body() d: CreateVehicleDto) { return this.service.createVehicle(d); }
  @Get('vehicles/expenses') @RequirePermission('drivingSchoolVehicles', 'view') vehicleExpenses(@Query() q: ListDrivingSchoolQueryDto) { return this.service.vehicleExpenses(q); }
  @Post('vehicles/expenses') @RequirePermission('drivingSchoolVehicles', 'create') createVehicleExpense(@Body() d: CreateVehicleExpenseDto) { return this.service.createVehicleExpense(d); }
  @Delete('vehicles/expenses/:id') @RequirePermission('drivingSchoolVehicles', 'delete') removeVehicleExpense(@Param('id') id: string) { return this.service.remove('drivingSchoolVehicleExpenses', id); }
  @Patch('vehicles/:id') @RequirePermission('drivingSchoolVehicles', 'update') updateVehicle(@Param('id') id: string, @Body() d: UpdateVehicleDto) { return this.service.updateVehicle(id, d); }
  @Delete('vehicles/:id') @RequirePermission('drivingSchoolVehicles', 'delete') removeVehicle(@Param('id') id: string) { return this.service.remove('drivingSchoolVehicles', id); }

  // Schedule & Lessons
  @Get('schedule') @RequirePermission('drivingSchoolLessons', 'view') schedule(@Query() q: ScheduleQueryDto) { return this.service.schedule(q.from, q.to); }
  @Post('lessons') @RequirePermission('drivingSchoolLessons', 'create') createLesson(@Body() d: CreateLessonDto) { return this.service.createLesson(d); }
  @Patch('lessons/:id') @RequirePermission('drivingSchoolLessons', 'update') updateLesson(@Param('id') id: string, @Body() d: UpdateLessonDto) { return this.service.updateLesson(id, d); }
  @Patch('lessons/:id/status') @RequirePermission('drivingSchoolLessons', 'update') lessonStatus(@Param('id') id: string, @Body() d: LessonStatusDto) { return this.service.setLessonStatus(id, d.status, d.studentSignatureDataUrl); }
  @Delete('lessons/:id') @RequirePermission('drivingSchoolLessons', 'delete') removeLesson(@Param('id') id: string) { return this.service.remove('drivingSchoolLessons', id); }

  // MEB Terms
  @Get('terms') @RequirePermission('drivingSchoolTerms', 'view') terms(@Query() q: ListDrivingSchoolQueryDto) { return this.service.terms(q); }
  @Post('terms') @RequirePermission('drivingSchoolTerms', 'create') createTerm(@Body() d: CreateTermDto) { return this.service.createTerm(d); }
  @Patch('terms/:id') @RequirePermission('drivingSchoolTerms', 'update') updateTerm(@Param('id') id: string, @Body() d: UpdateTermDto) { return this.service.updateTerm(id, d); }
  @Delete('terms/:id') @RequirePermission('drivingSchoolTerms', 'delete') removeTerm(@Param('id') id: string) { return this.service.remove('drivingSchoolTerms', id); }

  // MEB Exams & Candidates
  @Get('exams') @RequirePermission('drivingSchoolExams', 'view') exams(@Query() q: ListDrivingSchoolQueryDto) { return this.service.exams(q); }
  @Post('exams') @RequirePermission('drivingSchoolExams', 'create') createExam(@Body() d: CreateExamDto) { return this.service.createExam(d); }
  @Patch('exams/:id') @RequirePermission('drivingSchoolExams', 'update') updateExam(@Param('id') id: string, @Body() d: UpdateExamDto) { return this.service.updateExam(id, d); }
  @Delete('exams/:id') @RequirePermission('drivingSchoolExams', 'delete') removeExam(@Param('id') id: string) { return this.service.remove('drivingSchoolExams', id); }
  @Post('exams/:id/candidates') @RequirePermission('drivingSchoolExams', 'update') addCandidate(@Param('id') id: string, @Body() d: AddExamCandidateDto) { return this.service.addExamCandidate(id, d); }
  @Patch('exams/:id/candidates/:candidateId') @RequirePermission('drivingSchoolExams', 'update') updateCandidate(@Param('id') id: string, @Param('candidateId') candidateId: string, @Body() d: UpdateExamCandidateDto) { return this.service.updateExamCandidate(id, candidateId, d); }
  @Delete('exams/:id/candidates/:candidateId') @RequirePermission('drivingSchoolExams', 'update') removeCandidate(@Param('id') id: string, @Param('candidateId') candidateId: string) { return this.service.removeExamCandidate(id, candidateId); }

  // Finance: Student Accounts & Cash Ledger
  @Get('finance/accounts') @RequirePermission('drivingSchoolFinance', 'view') accounts(@Query() q: ListDrivingSchoolQueryDto) { return this.service.accounts(q); }
  @Post('finance/accounts') @RequirePermission('drivingSchoolFinance', 'create') createAccount(@Body() d: CreateAccountDto) { return this.service.createAccount(d); }
  @Delete('finance/accounts/:id') @RequirePermission('drivingSchoolFinance', 'delete') removeAccount(@Param('id') id: string) { return this.service.remove('drivingSchoolAccounts', id); }
  @Post('finance/accounts/:id/installments') @RequirePermission('drivingSchoolFinance', 'update') addAccountInstallment(@Param('id') id: string, @Body() d: AddAccountInstallmentDto) { return this.service.addAccountInstallment(id, d); }
  @Post('finance/accounts/:id/installments/:installmentId/pay') @RequirePermission('drivingSchoolFinance', 'update') payInstallment(@Param('id') id: string, @Param('installmentId') installmentId: string, @Body() d: PayInstallmentDto) { return this.service.payInstallment(id, installmentId, d.method); }
  @Post('finance/accounts/:id/installments/:installmentId/issue-invoice') @RequirePermission('drivingSchoolFinance', 'update') issueInstallmentInvoice(@Param('id') id: string, @Param('installmentId') installmentId: string, @Body() d: IssueInstallmentInvoiceDto) { return this.service.issueInstallmentInvoice(id, installmentId, d); }
  @Patch('finance/accounts/:id/installments/:installmentId') @RequirePermission('drivingSchoolFinance', 'update') updateInstallmentMeta(@Param('id') id: string, @Param('installmentId') installmentId: string, @Body() d: UpdateInstallmentMetaDto) { return this.service.updateInstallmentMeta(id, installmentId, d); }

  // Instructor Payroll & Fleet Cost Analytics
  @Get('payroll') @RequirePermission('drivingSchoolFinance', 'view') payroll(@Query('month') month?: string) { return this.service.monthlyPayroll(month); }

  // Pre-Registration / Lead CRM
  @Get('leads') @RequirePermission('drivingSchoolStudents', 'view') leads(@Query() q: ListDrivingSchoolQueryDto) { return this.service.leads(q); }
  @Post('leads') @RequirePermission('drivingSchoolStudents', 'create') createLead(@Body() d: CreateLeadDto) { return this.service.createLead(d); }
  @Patch('leads/:id') @RequirePermission('drivingSchoolStudents', 'update') updateLead(@Param('id') id: string, @Body() d: UpdateLeadDto) { return this.service.updateLead(id, d); }
  @Post('leads/:id/convert') @RequirePermission('drivingSchoolStudents', 'create') convertLead(@Param('id') id: string) { return this.service.convertLeadToStudent(id); }
  @Delete('leads/:id') @RequirePermission('drivingSchoolStudents', 'delete') removeLead(@Param('id') id: string) { return this.service.remove('drivingSchoolLeads', id); }

  @Get('finance/transactions') @RequirePermission('drivingSchoolFinance', 'view') transactions(@Query() q: ListDrivingSchoolQueryDto) { return this.service.transactions(q); }
  @Post('finance/transactions') @RequirePermission('drivingSchoolFinance', 'create') createTransaction(@Body() d: CreateTransactionDto) { return this.service.createTransaction(d); }
  @Delete('finance/transactions/:id') @RequirePermission('drivingSchoolFinance', 'delete') removeTransaction(@Param('id') id: string) { return this.service.remove('drivingSchoolTransactions', id); }

  // School Settings & Team
  @Get('settings') @RequirePermission('drivingSchoolSettings', 'view') getSettings() { return this.service.getSettings(); }
  @Patch('settings') @RequirePermission('drivingSchoolSettings', 'update') updateSettings(@Body() d: UpdateSchoolSettingsDto) { return this.service.updateSettings(d); }

  // Real RBAC Staff Accounts (Firebase Auth + Role Templates + Invite Mail)
  @Get('staff') @RequirePermission('drivingSchoolSettings', 'view') listStaff() { return this.staffService.list(); }
  @Post('staff') @RequirePermission('drivingSchoolSettings', 'update') inviteStaff(@Body() d: InviteDrivingSchoolStaffDto) { return this.staffService.invite(d); }
  @Post('staff/:uid/resend-invite') @RequirePermission('drivingSchoolSettings', 'update') resendStaffInvite(@Param('uid') uid: string) { return this.staffService.resendInvite(uid); }
  @Patch('staff/:uid') @RequirePermission('drivingSchoolSettings', 'update') updateStaff(@Param('uid') uid: string, @Body() d: UpdateDrivingSchoolStaffDto) { return this.staffService.update(uid, d); }
  @Delete('staff/:uid') @RequirePermission('drivingSchoolSettings', 'delete') removeStaff(@Param('uid') uid: string) { return this.staffService.remove(uid); }

  // Student MEB Document File Storage (PDF/Image Upload & Preview)
  @Post('students/:id/documents/:docKey')
  @RequirePermission('drivingSchoolStudents', 'update')
  uploadStudentDoc(@Param('id') id: string, @Param('docKey') docKey: string, @Body() d: UploadStudentDocDto) {
    return this.service.uploadStudentDocument(id, docKey, d);
  }
  @Get('students/:id/documents/:docKey')
  @RequirePermission('drivingSchoolStudents', 'view')
  getStudentDoc(@Param('id') id: string, @Param('docKey') docKey: string) {
    return this.service.getStudentDocument(id, docKey);
  }
  @Delete('students/:id/documents/:docKey')
  @RequirePermission('drivingSchoolStudents', 'update')
  deleteStudentDoc(@Param('id') id: string, @Param('docKey') docKey: string, @Query('uncheck') uncheck?: string) {
    return this.service.deleteStudentDocument(id, docKey, uncheck === 'true');
  }

  // WhatsApp & Email Reminder Center
  @Get('reminders/candidates') @RequirePermission('drivingSchoolDashboard', 'view') reminderCandidates() { return this.service.reminderCandidates(); }
  @Get('reminders/history') @RequirePermission('drivingSchoolDashboard', 'view') reminderHistory() { return this.service.reminderHistory(); }
  @Post('reminders/send') @RequirePermission('drivingSchoolStudents', 'update') sendReminder(@Body() d: SendReminderDto) { return this.service.sendReminder(d); }

  // Practice Exam Question Bank (DB-backed)
  @Get('practice/questions') @RequirePermission('drivingSchoolExams', 'view') practiceQuestions(@Query() q: ListPracticeQuestionsQueryDto) { return this.service.practiceQuestions(q); }
  @Post('practice/questions') @RequirePermission('drivingSchoolExams', 'create') createPracticeQuestion(@Body() d: CreatePracticeQuestionDto) { return this.service.createPracticeQuestion(d); }
  @Patch('practice/questions/:id') @RequirePermission('drivingSchoolExams', 'update') updatePracticeQuestion(@Param('id') id: string, @Body() d: UpdatePracticeQuestionDto) { return this.service.updatePracticeQuestion(id, d); }
  @Delete('practice/questions/:id') @RequirePermission('drivingSchoolExams', 'delete') removePracticeQuestion(@Param('id') id: string) { return this.service.remove('drivingSchoolPracticeQuestions', id); }

  // 34-Hour MEB Theory Class Schedule & Attendance
  @Get('theory-sessions') @RequirePermission('drivingSchoolTerms', 'view') theorySessions(@Query() q: ListDrivingSchoolQueryDto) { return this.service.theorySessions(q); }
  @Post('theory-sessions') @RequirePermission('drivingSchoolTerms', 'create') createTheorySession(@Body() d: CreateTheorySessionDto) { return this.service.createTheorySession(d); }
  @Patch('theory-sessions/:id') @RequirePermission('drivingSchoolTerms', 'update') updateTheorySession(@Param('id') id: string, @Body() d: UpdateTheorySessionDto) { return this.service.updateTheorySession(id, d); }
  @Patch('theory-sessions/:id/attendance') @RequirePermission('drivingSchoolTerms', 'update') setTheoryAttendance(@Param('id') id: string, @Body() d: UpdateTheoryAttendanceDto) { return this.service.setTheoryAttendance(id, d.attendeeIds); }
  @Delete('theory-sessions/:id') @RequirePermission('drivingSchoolTerms', 'delete') removeTheorySession(@Param('id') id: string) { return this.service.remove('drivingSchoolTheorySessions', id); }

  // MEB Ek-2 Driving Maneuver Evaluation Scorecard
  @Get('driving-evaluations') @RequirePermission('drivingSchoolLessons', 'view') drivingEvaluations(@Query() q: ListDrivingSchoolQueryDto) { return this.service.drivingEvaluations(q); }
  @Post('driving-evaluations') @RequirePermission('drivingSchoolLessons', 'update') createDrivingEvaluation(@Body() d: CreateDrivingEvaluationDto) { return this.service.createDrivingEvaluation(d); }
  @Patch('driving-evaluations/:id') @RequirePermission('drivingSchoolLessons', 'update') updateDrivingEvaluation(@Param('id') id: string, @Body() d: UpdateDrivingEvaluationDto) { return this.service.updateDrivingEvaluation(id, d); }
  @Delete('driving-evaluations/:id') @RequirePermission('drivingSchoolLessons', 'delete') removeDrivingEvaluation(@Param('id') id: string) { return this.service.remove('drivingSchoolDrivingEvaluations', id); }

  // Multi-Branch Management
  @Get('branches') @RequirePermission('drivingSchoolSettings', 'view') branches(@Query() q: ListDrivingSchoolQueryDto) { return this.service.branches(q); }
  @Post('branches') @RequirePermission('drivingSchoolSettings', 'update') createBranch(@Body() d: CreateBranchDto) { return this.service.createBranch(d); }
  @Patch('branches/:id') @RequirePermission('drivingSchoolSettings', 'update') updateBranch(@Param('id') id: string, @Body() d: UpdateBranchDto) { return this.service.updateBranch(id, d); }
  @Delete('branches/:id') @RequirePermission('drivingSchoolSettings', 'delete') removeBranch(@Param('id') id: string) { return this.service.removeBranch(id); }
}
