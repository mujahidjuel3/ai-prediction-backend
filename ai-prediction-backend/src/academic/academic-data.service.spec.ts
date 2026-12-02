import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AcademicDataService, MANUAL_RECORD_VERSION } from './academic-data.service';

const admin = { id: 'admin-1', email: 'admin@example.edu', role: Role.ADMIN };
const teacher = { id: 'teacher-1', email: 'teacher@example.edu', role: Role.TEACHER };
const student = { id: 'student-user', email: 'student@example.edu', role: Role.STUDENT };

function harness() {
  const prisma = {
    student: { count: jest.fn().mockResolvedValueOnce(10).mockResolvedValue(0) },
    courseResult: { count: jest.fn(async () => 0), findMany: jest.fn(async () => []), create: jest.fn(async (args) => ({ id: 'result-1', ...args.data })), update: jest.fn() },
    academicSummary: { count: jest.fn(async () => 0), findUnique: jest.fn(async () => null), create: jest.fn(async (args) => ({ id: 'summary-1', ...args.data })), update: jest.fn() },
    enrollment: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0), findUnique: jest.fn(), update: jest.fn() },
    auditLog: { create: jest.fn(async () => ({ id: 'audit-1' })), findMany: jest.fn(async () => []) },
    $transaction: jest.fn(async (queries: Promise<unknown>[]) => Promise.all(queries)),
  };
  return { service: new AcademicDataService(prisma as never), prisma };
}

describe('academic data management', () => {
  it('reports missing institutional labels and excludes demo counts from outcome readiness', async () => {
    const { service, prisma } = harness();
    prisma.courseResult.count.mockReset();
    prisma.courseResult.count.mockResolvedValueOnce(0).mockResolvedValueOnce(4);
    const report = await service.completeness(admin);
    expect(report.data.missingCourseResults).toBe(10);
    expect(report.data.demoCourseResultsExcluded).toBe(4);
    expect(report.data.outcomeLabels.dropoutRisk).toMatch(/missing explicit dropout/);
    expect(report.data.trainingBlocked).toBe(true);
    await expect(service.completeness(student)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('does not overwrite an existing course result or invent a blank GPA', async () => {
    const { service, prisma } = harness();
    prisma.enrollment.findUnique.mockResolvedValue({ id: 'enr-1', studentId: 's1', offeringId: 'o1', offering: { courseId: 'c1', termId: 't1', course: { credits: 3 } }, courseResult: { id: 'old', calculationVersion: 'NU-GPA-v1' } });
    await expect(service.saveCourseResult(admin, { enrollmentId: 'enr-1', letterGrade: 'F', gradePoint: 0 })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.courseResult.update).not.toHaveBeenCalled();
    await expect(service.saveSummary(admin, { studentId: 's1', termId: 't1' })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.academicSummary.create).not.toHaveBeenCalled();
  });

  it('records an explicit manual result and writes an audit row', async () => {
    const { service, prisma } = harness();
    prisma.enrollment.findUnique.mockResolvedValue({ id: 'enr-1', studentId: 's1', offeringId: 'o1', offering: { courseId: 'c1', termId: 't1', course: { credits: 3 } }, courseResult: null });
    const saved = await service.saveCourseResult(admin, { enrollmentId: 'enr-1', letterGrade: 'B', gradePoint: 3 });
    expect(saved.data.calculationVersion).toBe(MANUAL_RECORD_VERSION);
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'COURSE_RESULT_RECORDED', actorId: admin.id }) }));
    await expect(service.updateEnrollment(teacher, 'enr-1', 'COMPLETED' as never)).rejects.toBeInstanceOf(ForbiddenException);
  });
});
