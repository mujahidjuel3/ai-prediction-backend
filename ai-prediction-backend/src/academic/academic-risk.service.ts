import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnrollmentStatus, Prisma, Role } from '@prisma/client';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../prisma/prisma.module';
import { GPA_CALCULATION_VERSION } from './grading';
import {
  decideRisk,
  isDemoVersion,
  RISK_CALCULATION_VERSION,
  storedSeverity,
  type AssessmentInput,
  type CourseResultInput,
  type RiskAnalysis,
  type RiskReason,
} from './academic-risk';

const RULE_CATEGORIES = ['ATTENDANCE', 'ASSESSMENT', 'TERM_GPA', 'CGPA', 'FAILED_COURSE'] as const;
const ANALYSIS_LIMIT = 300;

function asNumber(value: { toString(): string } | number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value.toString());
  return Number.isFinite(parsed) ? parsed : null;
}

@Injectable()
export class AcademicRiskService {
  constructor(private readonly prisma: PrismaService, @Optional() @Inject(ConfigService) private readonly config?: ConfigService) {}

  /** Proposed bands stay unapproved until ACADEMIC_RISK_THRESHOLDS_APPROVED is explicitly configured. */
  thresholdApproval(): 'approved' | 'pending_admin_approval' {
    return this.config?.get<boolean>('ACADEMIC_RISK_THRESHOLDS_APPROVED') === true ? 'approved' : 'pending_admin_approval';
  }

  async analyze(actor: AuthUser, termId: string, studentId?: string) {
    this.assertRole(actor);
    if (actor.role === Role.TEACHER && !studentId) {
      throw new ForbiddenException('Teachers can analyze only a student in an assigned offering');
    }
    if (studentId) await this.assertTeacherAccess(actor, studentId, termId);
    const analyses = await this.build(termId, studentId);
    const approval = this.thresholdApproval();
    if (approval !== 'approved') {
      const preview = await this.previewPublish(analyses, termId);
      return {
        engine: 'Rule-Based Academic Risk Analysis' as const,
        calculationVersion: RISK_CALCULATION_VERSION,
        thresholdApproval: approval,
        persistence: 'dry_run' as const,
        emailSent: false,
        alertsCreated: 0,
        notificationsCreated: 0,
        alertsWouldCreate: preview.alertsWouldCreate,
        notificationsWouldCreate: preview.notificationsWouldCreate,
        termId,
        analyses,
        message: 'Thresholds are pending admin approval. Analysis ran as a dry-run preview; RiskAlert and Notification rows were not persisted.',
      };
    }
    const published = await this.publish(analyses, termId);
    return {
      engine: 'Rule-Based Academic Risk Analysis' as const,
      calculationVersion: RISK_CALCULATION_VERSION,
      thresholdApproval: approval,
      persistence: 'persisted' as const,
      emailSent: false,
      ...published,
      analyses,
    };
  }

  async read(actor: AuthUser, studentId: string, termId?: string) {
    this.assertRole(actor);
    const student = await this.prisma.student.findUnique({ where: { id: studentId }, select: { id: true } });
    if (!student) throw new NotFoundException('Student not found');
    const term = termId
      ? await this.prisma.academicTerm.findUnique({ where: { id: termId }, select: { id: true } })
      : await this.prisma.academicTerm.findFirst({
          where: { offerings: { some: { enrollments: { some: { studentId, status: { not: EnrollmentStatus.WITHDRAWN } } } } } },
          orderBy: { startsAt: 'desc' },
          select: { id: true },
        });
    if (termId && !term) throw new NotFoundException('Academic term not found');
    if (term) await this.assertTeacherAccess(actor, studentId, term.id);
    const analysis = term ? (await this.build(term.id, studentId))[0] ?? this.empty(new Date().toISOString()) : this.empty(new Date().toISOString());
    const alerts = await this.prisma.riskAlert.findMany({
      where: { studentId, category: { in: [...RULE_CATEGORIES] }, ...(term ? { termId: term.id } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, category: true, severity: true, reason: true, recommendation: true, status: true, createdAt: true, resolvedAt: true, termId: true },
    });
    return { data: { analysis, alerts, emailSent: false } };
  }

  async summary(actor: AuthUser) {
    this.assertRole(actor);
    const teacherScope = actor.role === Role.TEACHER
      ? { student: { is: { enrollments: { some: { status: EnrollmentStatus.ENROLLED, offering: { teacher: { userId: actor.id } } } } } } }
      : {};
    const where = { category: { in: [...RULE_CATEGORIES] }, status: { in: ['OPEN' as const, 'ACKNOWLEDGED' as const] }, ...teacherScope };
    const grouped = await this.prisma.riskAlert.groupBy({ by: ['severity', 'status'], where, _count: true });
    return {
      data: {
        engine: 'Rule-Based Academic Risk Analysis' as const,
        calculationVersion: RISK_CALCULATION_VERSION,
        thresholdApproval: this.thresholdApproval(),
        emailEnabled: false,
        openAlerts: grouped.reduce((sum, row) => sum + row._count, 0),
        bySeverityAndStatus: grouped,
      },
    };
  }

  private assertRole(actor: AuthUser) {
    if (actor.role === Role.STUDENT) throw new ForbiddenException('Academic risk analysis is limited to administrators and teachers');
  }

  private async assertTeacherAccess(actor: AuthUser, studentId: string, termId: string) {
    if (actor.role !== Role.TEACHER) return;
    const assigned = await this.prisma.courseOffering.count({
      where: { termId, teacher: { userId: actor.id }, enrollments: { some: { studentId, status: EnrollmentStatus.ENROLLED } } },
    });
    if (!assigned) throw new ForbiddenException('Student is not in an assigned offering for this term');
  }

  private empty(analyzedAt: string): RiskAnalysis {
    return decideRisk({
      attendanceStatuses: [],
      assessments: [],
      gpa: null,
      cgpa: null,
      gpaCalculationVersion: null,
      courseResults: [],
      analyzedAt,
    });
  }

  private async build(termId: string, studentId?: string): Promise<Array<RiskAnalysis & { studentId: string; termId: string }>> {
    const term = await this.prisma.academicTerm.findUnique({ where: { id: termId }, select: { id: true } });
    if (!term) throw new NotFoundException('Academic term not found');
    const enrollments = await this.prisma.enrollment.findMany({
      where: { status: { not: EnrollmentStatus.WITHDRAWN }, offering: { termId }, ...(studentId ? { studentId } : {}) },
      distinct: ['studentId'],
      select: { studentId: true },
      orderBy: { studentId: 'asc' },
      take: ANALYSIS_LIMIT + 1,
    });
    if (!studentId && enrollments.length > ANALYSIS_LIMIT) {
      throw new BadRequestException(`This term has more than ${ANALYSIS_LIMIT} students. Analyze one student at a time.`);
    }
    if (studentId && enrollments.length === 0) throw new NotFoundException('Student has no enrollment in this term');
    const studentIds = enrollments.map((row) => row.studentId);
    const [attendance, scores, summaries, results] = await Promise.all([
      this.prisma.attendanceRecord.findMany({
        where: { studentId: { in: studentIds }, offering: { termId } },
        select: { studentId: true, status: true },
      }),
      this.prisma.assessmentScore.findMany({
        where: { studentId: { in: studentIds }, assessment: { offering: { termId } } },
        select: {
          studentId: true,
          score: true,
          assessment: { select: { maxScore: true, weight: true, offering: { select: { course: { select: { code: true, name: true } } } } } },
        },
      }),
      this.prisma.academicSummary.findMany({
        where: { studentId: { in: studentIds }, termId, NOT: { calculationVersion: { contains: 'DEMO', mode: 'insensitive' } } },
        select: { studentId: true, gpa: true, cgpa: true, calculationVersion: true },
      }),
      this.prisma.courseResult.findMany({
        where: { studentId: { in: studentIds }, termId },
        select: { studentId: true, courseId: true, status: true, letterGrade: true, gradePoint: true, calculationVersion: true, course: { select: { code: true, name: true } } },
      }),
    ]);
    const analyzedAt = new Date().toISOString();
    return studentIds.map((id) => {
      const summary = summaries.find((row) => row.studentId === id && row.calculationVersion === GPA_CALCULATION_VERSION && !isDemoVersion(row.calculationVersion));
      const assessments: AssessmentInput[] = scores.filter((row) => row.studentId === id).map((row) => ({
        courseCode: row.assessment.offering.course.code,
        courseName: row.assessment.offering.course.name,
        score: asNumber(row.score),
        maxScore: asNumber(row.assessment.maxScore) ?? 0,
        weight: asNumber(row.assessment.weight),
      }));
      const courseResults: CourseResultInput[] = results.filter((row) => row.studentId === id).map((row) => ({
        courseId: row.courseId,
        courseCode: row.course.code,
        courseName: row.course.name,
        calculationVersion: row.calculationVersion,
        status: row.status,
        letterGrade: row.letterGrade,
        gradePoint: asNumber(row.gradePoint),
      }));
      return {
        studentId: id,
        termId,
        ...decideRisk({
          attendanceStatuses: attendance.filter((row) => row.studentId === id).map((row) => row.status),
          assessments,
          gpa: asNumber(summary?.gpa),
          cgpa: asNumber(summary?.cgpa),
          gpaCalculationVersion: summary?.calculationVersion ?? null,
          courseResults,
          analyzedAt,
        }),
        thresholdApproval: this.thresholdApproval(),
      };
    });
  }

  private async previewPublish(analyses: Array<RiskAnalysis & { studentId: string; termId: string }>, termId: string) {
    const actionable = analyses.flatMap((analysis) => analysis.actionable.map((reason) => ({ analysis, reason })));
    if (!actionable.length) return { alertsWouldCreate: 0, notificationsWouldCreate: 0, termId };
    const admins = await this.prisma.user.findMany({
      where: { role: Role.ADMIN, status: 'ACTIVE' },
      select: { id: true, preference: { select: { inApp: true } } },
    });
    const eligibleAdmins = admins.filter((admin) => !(admin.preference && admin.preference.inApp === false));
    let alertsWouldCreate = 0;
    let notificationsWouldCreate = 0;
    for (const item of actionable) {
      const existing = await this.prisma.riskAlert.findFirst({
        where: {
          studentId: item.analysis.studentId,
          termId: item.analysis.termId,
          category: item.reason.ruleId,
          status: { in: ['OPEN', 'ACKNOWLEDGED'] },
        },
        select: { id: true },
      });
      if (existing) continue;
      alertsWouldCreate += 1;
      notificationsWouldCreate += eligibleAdmins.length;
    }
    return { alertsWouldCreate, notificationsWouldCreate, termId };
  }

  private async publish(analyses: Array<RiskAnalysis & { studentId: string; termId: string }>, termId: string) {
    const actionable = analyses.flatMap((analysis) => analysis.actionable.map((reason) => ({ analysis, reason })));
    if (!actionable.length) return { alertsCreated: 0, notificationsCreated: 0, termId };
    const admins = await this.prisma.user.findMany({
      where: { role: Role.ADMIN, status: 'ACTIVE' },
      select: { id: true, preference: { select: { inApp: true } } },
    });
    let alertsCreated = 0;
    let notificationsCreated = 0;
    for (const item of actionable) {
      const created = await this.createAlert(item.analysis.studentId, item.analysis.termId, item.reason);
      if (!created) continue;
      alertsCreated += 1;
      notificationsCreated += await this.notifyAdmins(created.id, item.reason, admins);
    }
    return { alertsCreated, notificationsCreated, termId };
  }

  private async createAlert(studentId: string, termId: string, reason: RiskReason) {
    const existing = await this.prisma.riskAlert.findFirst({
      where: { studentId, termId, category: reason.ruleId, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
      select: { id: true },
    });
    if (existing) return null;
    return this.prisma.riskAlert.create({
      data: {
        studentId,
        termId,
        category: reason.ruleId,
        severity: storedSeverity(reason.classification),
        reason: reason.summary.slice(0, 2000),
        recommendation: JSON.stringify({
          engine: 'Rule-Based Academic Risk Analysis',
          calculationVersion: RISK_CALCULATION_VERSION,
          thresholdApproval: this.thresholdApproval(),
          ruleId: reason.ruleId,
          classification: reason.classification,
          metrics: reason.metrics,
        }).slice(0, 2000),
        status: 'OPEN',
      },
      select: { id: true },
    });
  }

  private async notifyAdmins(alertId: string, reason: RiskReason, admins: Array<{ id: string; preference: { inApp: boolean } | null }>) {
    let created = 0;
    for (const admin of admins) {
      if (admin.preference && admin.preference.inApp === false) continue;
      const idempotencyKey = `risk:${alertId}:${admin.id}`;
      const duplicate = await this.prisma.notification.findUnique({ where: { idempotencyKey }, select: { id: true } });
      if (duplicate) continue;
      try {
        await this.prisma.notification.create({
          data: {
            recipientId: admin.id,
            alertId,
            title: `Rule-based academic risk: ${reason.classification}`.slice(0, 180),
            message: reason.summary.slice(0, 1000),
            idempotencyKey,
            inAppVisible: true,
          },
        });
        created += 1;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue;
        throw error;
      }
    }
    return created;
  }
}
