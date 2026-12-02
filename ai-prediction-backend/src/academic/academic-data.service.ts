import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { CourseResultStatus, EnrollmentStatus, Prisma, Role } from '@prisma/client';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { pageQuery } from '../common/pagination';
import { PrismaService } from '../prisma/prisma.module';

export const MANUAL_RECORD_VERSION = 'MANUAL-ENTRY-v1';

const institutionalVersion = { not: { contains: 'DEMO' } };

@Injectable()
export class AcademicDataService {
  constructor(private readonly prisma: PrismaService) {}

  async completeness(actor: AuthUser) {
    this.assertStaff(actor);
    const active = { status: 'ACTIVE' as const };
    const [totalStudents, withEnrollment, withAttendance, withAssessment, withCourseResult, withGpa, institutionalResults, institutionalSummaries, termsWithResults, demoResults] = await Promise.all([
      this.prisma.student.count({ where: active }),
      this.prisma.student.count({ where: { ...active, enrollments: { some: {} } } }),
      this.prisma.student.count({ where: { ...active, attendance: { some: {} } } }),
      this.prisma.student.count({ where: { ...active, scores: { some: { score: { not: null } } } } }),
      this.prisma.student.count({ where: { ...active, courseResults: { some: { calculationVersion: institutionalVersion } } } }),
      this.prisma.student.count({ where: { ...active, summaries: { some: { calculationVersion: institutionalVersion, OR: [{ gpa: { not: null } }, { cgpa: { not: null } }] } } } }),
      this.prisma.courseResult.count({ where: { calculationVersion: institutionalVersion } }),
      this.prisma.academicSummary.count({ where: { calculationVersion: institutionalVersion } }),
      this.prisma.courseResult.findMany({ where: { calculationVersion: institutionalVersion }, distinct: ['termId'], select: { termId: true } }),
      this.prisma.courseResult.count({ where: { calculationVersion: { contains: 'DEMO' } } }),
    ]);
    const termCount = termsWithResults.length;
    return {
      data: {
        totalStudents,
        studentsWithAcademicRecords: withCourseResult,
        missingSemesterEnrollment: totalStudents - withEnrollment,
        missingAttendance: totalStudents - withAttendance,
        missingAssessments: totalStudents - withAssessment,
        missingCourseResults: totalStudents - withCourseResult,
        missingGpaOrCgpa: totalStudents - withGpa,
        institutionalCourseResults: institutionalResults,
        institutionalSummaries,
        termsWithInstitutionalResults: termCount,
        demoCourseResultsExcluded: demoResults,
        outcomeLabels: {
          nextSemesterCourseFailure: termCount < 2 ? 'missing later-term failure labels' : 'later-term results exist; class balance is not assumed',
          academicPerformanceDecline: termCount < 2 ? 'missing paired GPA across two terms' : 'multiple terms exist; decline labels are not assumed',
          dropoutRisk: 'missing explicit dropout or continuation labels',
          futureGpa: termCount < 2 ? 'missing held-out next-term GPA labels' : 'multiple terms exist; next-term GPA pairs are not assumed',
        },
        trainingBlocked: true,
        note: 'Missing values are not filled. DEMO calculation versions are excluded from institutional counts.',
      },
    };
  }

  async enrollments(actor: AuthUser, query: { page?: string; pageSize?: string; q?: string; status?: string; termId?: string }) {
    this.assertStaff(actor);
    const page = pageQuery(query.page, query.pageSize);
    const tokens = (query.q ?? '').trim().split(/\s+/).filter(Boolean);
    const where: Prisma.EnrollmentWhereInput = {
      ...(query.status && Object.values(EnrollmentStatus).includes(query.status as EnrollmentStatus) ? { status: query.status as EnrollmentStatus } : {}),
      ...(query.termId ? { offering: { termId: query.termId } } : {}),
      ...(tokens.length ? { AND: tokens.map((token) => ({ student: { OR: [{ name: { contains: token, mode: 'insensitive' as const } }, { studentNumber: { contains: token, mode: 'insensitive' as const } }] } })) } : {}),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.enrollment.findMany({
        where,
        skip: page.skip,
        take: page.pageSize,
        orderBy: { enrolledAt: 'desc' },
        include: { student: { select: { id: true, studentNumber: true, name: true, status: true } }, offering: { include: { course: { select: { code: true, name: true } }, term: { select: { id: true, code: true, label: true } } } }, courseResult: { select: { id: true, letterGrade: true, gradePoint: true, status: true, calculationVersion: true } } },
      }),
      this.prisma.enrollment.count({ where }),
    ]);
    return { data, meta: { page: page.page, pageSize: page.pageSize, total, totalPages: Math.ceil(total / page.pageSize) } };
  }

  async updateEnrollment(actor: AuthUser, id: string, status: EnrollmentStatus) {
    this.assertAdmin(actor);
    const current = await this.prisma.enrollment.findUnique({ where: { id }, select: { id: true, status: true, studentId: true } });
    if (!current) throw new NotFoundException('Enrollment not found');
    if (current.status === status) return { data: current };
    const saved = await this.prisma.enrollment.update({ where: { id }, data: { status } });
    await this.audit(actor, 'ENROLLMENT_STATUS_UPDATED', id, { studentId: current.studentId, from: current.status, to: status });
    return { data: saved };
  }

  async saveCourseResult(actor: AuthUser, input: { enrollmentId: string; percentage?: number | null; letterGrade?: string | null; gradePoint?: number | null; confirmReplace?: boolean }) {
    this.assertAdmin(actor);
    if (input.letterGrade == null && input.gradePoint == null && input.percentage == null) {
      throw new ConflictException('Provide a recorded percentage, letter grade, or grade point. Missing values are not invented.');
    }
    const enrollment = await this.prisma.enrollment.findUnique({ where: { id: input.enrollmentId }, include: { offering: { include: { course: true } }, courseResult: true } });
    if (!enrollment) throw new NotFoundException('Enrollment not found');
    const existing = enrollment.courseResult;
    if (existing && !input.confirmReplace) throw new ConflictException('A course result already exists. Confirm replacement before changing it. Existing values were not overwritten.');
    const data = {
      percentage: input.percentage ?? null,
      letterGrade: input.letterGrade?.trim().toUpperCase() || null,
      gradePoint: input.gradePoint ?? null,
      status: input.letterGrade || input.gradePoint != null ? CourseResultStatus.CALCULATED : CourseResultStatus.INCOMPLETE,
      calculationVersion: MANUAL_RECORD_VERSION,
      calculatedAt: new Date(),
    };
    const saved = existing
      ? await this.prisma.courseResult.update({ where: { id: existing.id }, data })
      : await this.prisma.courseResult.create({
        data: { ...data, enrollmentId: enrollment.id, studentId: enrollment.studentId, courseId: enrollment.offering.courseId, offeringId: enrollment.offeringId, termId: enrollment.offering.termId, credits: enrollment.offering.course.credits },
      });
    await this.audit(actor, existing ? 'COURSE_RESULT_REPLACED' : 'COURSE_RESULT_RECORDED', saved.id, { enrollmentId: enrollment.id, studentId: enrollment.studentId, calculationVersion: MANUAL_RECORD_VERSION });
    return { data: saved };
  }

  async saveSummary(actor: AuthUser, input: { studentId: string; termId: string; gpa?: number | null; cgpa?: number | null; confirmReplace?: boolean }) {
    this.assertAdmin(actor);
    if (input.gpa == null && input.cgpa == null) throw new ConflictException('Provide a recorded GPA or CGPA. Missing values are not invented.');
    const existing = await this.prisma.academicSummary.findUnique({ where: { studentId_termId_calculationVersion: { studentId: input.studentId, termId: input.termId, calculationVersion: MANUAL_RECORD_VERSION } } });
    if (existing && !input.confirmReplace) throw new ConflictException('A manual GPA record already exists for this term. Confirm replacement before changing it.');
    const saved = existing
      ? await this.prisma.academicSummary.update({ where: { id: existing.id }, data: { gpa: input.gpa ?? null, cgpa: input.cgpa ?? null, calculatedAt: new Date() } })
      : await this.prisma.academicSummary.create({ data: { studentId: input.studentId, termId: input.termId, gpa: input.gpa ?? null, cgpa: input.cgpa ?? null, calculationVersion: MANUAL_RECORD_VERSION } });
    await this.audit(actor, existing ? 'GPA_RECORD_REPLACED' : 'GPA_RECORD_RECORDED', saved.id, { studentId: input.studentId, termId: input.termId, calculationVersion: MANUAL_RECORD_VERSION });
    return { data: saved };
  }

  async history(actor: AuthUser, entityType?: string, entityId?: string) {
    this.assertAdmin(actor);
    const rows = await this.prisma.auditLog.findMany({
      where: { ...(entityType ? { entityType } : { entityType: { in: ['Enrollment', 'CourseResult', 'AcademicSummary', 'ImportJob'] } }), ...(entityId ? { entityId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, action: true, entityType: true, entityId: true, actorId: true, createdAt: true },
    });
    return { data: rows };
  }

  private assertStaff(actor: AuthUser) {
    if (actor.role === Role.STUDENT) throw new ForbiddenException('Academic data management is limited to administrators and teachers');
  }

  private assertAdmin(actor: AuthUser) {
    if (actor.role !== Role.ADMIN) throw new ForbiddenException('Only an administrator can change academic records');
  }

  private audit(actor: AuthUser, action: string, entityId: string, changes: Prisma.InputJsonValue) {
    const entityType = action.startsWith('ENROLLMENT') ? 'Enrollment' : action.startsWith('GPA') ? 'AcademicSummary' : 'CourseResult';
    return this.prisma.auditLog.create({ data: { actorId: actor.id, action, entityType, entityId, changes } });
  }
}
