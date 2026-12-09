import { ForbiddenException } from '@nestjs/common';
import { GPA_CALCULATION_VERSION } from './grading';
import { attendanceFromStatuses, assessmentAverage } from './academic-metrics';
import { decideRisk, institutionalCourseResults, RISK_CALCULATION_VERSION } from './academic-risk';
import { AcademicRiskService } from './academic-risk.service';
import type { AuthUser } from '../common/decorators/current-user.decorator';

const analyzedAt = '2026-12-02T00:00:00.000Z';
const admin: AuthUser = { id: 'admin-1', email: 'admin@example.test', role: 'ADMIN' };
const student: AuthUser = { id: 'student-1', email: 'student@example.test', role: 'STUDENT' };
const teacher: AuthUser = { id: 'teacher-1', email: 'teacher@example.test', role: 'TEACHER' };

describe('academic metrics', () => {
  it('counts present and late, excludes excused, and keeps missing attendance unavailable', () => {
    expect(attendanceFromStatuses([])).toMatchObject({ percent: null, excused: 0, counted: 0 });
    expect(attendanceFromStatuses(['EXCUSED', 'EXCUSED'])).toMatchObject({ percent: null, excused: 2, counted: 0 });
    const mixed = attendanceFromStatuses(['PRESENT', 'LATE', 'ABSENT', 'EXCUSED']);
    expect(mixed).toMatchObject({ present: 1, late: 1, absent: 1, excused: 1, counted: 3, attended: 2 });
    expect(mixed.percent).toBeCloseTo(66.666, 2);
  });

  it('weights recorded assessments and does not treat a missing score as zero', () => {
    expect(assessmentAverage([])).toBeNull();
    expect(assessmentAverage([{ percent: 80, weight: 1 }, { percent: 40, weight: 1 }])).toBe(60);
    expect(assessmentAverage([{ percent: 80, weight: 3 }, { percent: 50, weight: 1 }])).toBe(72.5);
    expect(assessmentAverage([{ percent: 80, weight: 0 }, { percent: 40, weight: 1 }])).toBe(60);
  });
});

describe('rule-based academic risk', () => {
  it('excludes DEMO course results and DEMO calculation versions from GPA', () => {
    expect(institutionalCourseResults([
      { courseId: 'c1', courseCode: 'CSE101', courseName: 'Intro', calculationVersion: 'DEMO-IST-CSE-v2', status: 'CALCULATED', letterGrade: 'F', gradePoint: 0 },
    ])).toEqual([]);
    const analysis = decideRisk({
      attendanceStatuses: [],
      assessments: [],
      gpa: 1,
      cgpa: 1,
      gpaCalculationVersion: 'DEMO-IST-CSE-v2',
      courseResults: [{ courseId: 'c1', courseCode: 'CSE101', courseName: 'Intro', calculationVersion: 'DEMO-IST-CSE-v2', status: 'CALCULATED', letterGrade: 'F', gradePoint: 0 }],
      analyzedAt,
    });
    expect(analysis.classification).toBeNull();
    expect(analysis.actionable).toEqual([]);
    expect(analysis.gpa).toBeNull();
    expect(analysis.completeness.gpa).toBe('unavailable');
  });

  it('classifies each proposed band and leaves low results without an alert', () => {
    const low = decideRisk({
      attendanceStatuses: ['PRESENT', 'PRESENT', 'PRESENT', 'PRESENT'],
      assessments: [{ courseCode: 'CSE101', courseName: 'Intro', score: 90, maxScore: 100, weight: 1 }],
      gpa: 3.5,
      cgpa: 3.4,
      gpaCalculationVersion: GPA_CALCULATION_VERSION,
      courseResults: [],
      analyzedAt,
    });
    expect(low.classification).toBe('LOW');
    expect(low.actionable).toEqual([]);
    expect(low.calculationVersion).toBe(RISK_CALCULATION_VERSION);

    const medium = decideRisk({ attendanceStatuses: ['PRESENT', 'PRESENT', 'PRESENT', 'PRESENT', 'ABSENT'], assessments: [], gpa: null, cgpa: null, gpaCalculationVersion: null, courseResults: [], analyzedAt });
    expect(medium.reasons.find((reason) => reason.ruleId === 'ATTENDANCE')?.classification).toBe('MEDIUM');

    const high = decideRisk({ attendanceStatuses: ['PRESENT', 'PRESENT', 'PRESENT', 'PRESENT', 'PRESENT', 'PRESENT', 'PRESENT', 'ABSENT', 'ABSENT', 'ABSENT'], assessments: [], gpa: null, cgpa: null, gpaCalculationVersion: null, courseResults: [], analyzedAt });
    expect(high.reasons[0].classification).toBe('HIGH');

    const critical = decideRisk({ attendanceStatuses: ['ABSENT', 'ABSENT'], assessments: [], gpa: null, cgpa: null, gpaCalculationVersion: null, courseResults: [], analyzedAt });
    expect(critical.classification).toBe('CRITICAL');
    expect(critical.actionable.map((reason) => reason.ruleId)).toEqual(['ATTENDANCE']);
  });

  it('uses verified GPA and an explicit failing course, and does not alert on missing data', () => {
    const missing = decideRisk({ attendanceStatuses: [], assessments: [{ courseCode: 'CSE101', courseName: 'Intro', score: null, maxScore: 100, weight: 1 }], gpa: null, cgpa: null, gpaCalculationVersion: GPA_CALCULATION_VERSION, courseResults: [], analyzedAt });
    expect(missing.classification).toBeNull();
    expect(missing.assessmentAverage).toBeNull();
    expect(missing.actionable).toEqual([]);

    const recorded = decideRisk({
      attendanceStatuses: [],
      assessments: [],
      gpa: 2.2,
      cgpa: 1.8,
      gpaCalculationVersion: GPA_CALCULATION_VERSION,
      courseResults: [{ courseId: 'c1', courseCode: 'CSE201', courseName: 'Algorithms', calculationVersion: GPA_CALCULATION_VERSION, status: 'CALCULATED', letterGrade: 'F', gradePoint: 0 }],
      analyzedAt,
    });
    expect(recorded.reasons.map((reason) => reason.ruleId)).toEqual(['TERM_GPA', 'CGPA', 'FAILED_COURSE']);
    expect(recorded.classification).toBe('CRITICAL');
    expect(recorded.courseWeaknesses[0].courseCode).toBe('CSE201');
    expect(recorded.notes).toEqual([]);
  });

  it('notes a repeated course without creating an alert from repetition alone', () => {
    const analysis = decideRisk({
      attendanceStatuses: [],
      assessments: [],
      gpa: null,
      cgpa: null,
      gpaCalculationVersion: null,
      courseResults: [
        { courseId: 'c1', courseCode: 'CSE101', courseName: 'Intro', calculationVersion: GPA_CALCULATION_VERSION, status: 'CALCULATED', letterGrade: 'B', gradePoint: 3 },
        { courseId: 'c1', courseCode: 'CSE101', courseName: 'Intro', calculationVersion: GPA_CALCULATION_VERSION, status: 'CALCULATED', letterGrade: 'A', gradePoint: 3.75 },
      ],
      analyzedAt,
    });
    expect(analysis.actionable).toEqual([]);
    expect(analysis.notes[0]).toContain('CSE101');
  });
});

describe('AcademicRiskService alert publishing', () => {
  const termId = 'term-1';
  const studentId = 'student-1';

  function config(approved: boolean) {
    return { get: jest.fn((key: string) => (key === 'ACADEMIC_RISK_THRESHOLDS_APPROVED' ? approved : undefined)) };
  }

  function prisma(overrides?: { existingAlert?: { id: string } | null }) {
    const notification = { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: 'notice-1' }) };
    const riskAlert = {
      findFirst: jest.fn().mockResolvedValue(overrides?.existingAlert ?? null),
      create: jest.fn().mockResolvedValue({ id: 'alert-1' }),
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn(),
    };
    return {
      academicTerm: { findUnique: jest.fn().mockResolvedValue({ id: termId }), findFirst: jest.fn() },
      student: { findUnique: jest.fn().mockResolvedValue({ id: studentId }) },
      enrollment: { findMany: jest.fn().mockResolvedValue([{ studentId }]) },
      attendanceRecord: { findMany: jest.fn().mockResolvedValue([{ studentId, status: 'ABSENT' }, { studentId, status: 'ABSENT' }]) },
      assessmentScore: { findMany: jest.fn().mockResolvedValue([]) },
      academicSummary: { findMany: jest.fn().mockResolvedValue([]) },
      courseResult: { findMany: jest.fn().mockResolvedValue([]) },
      courseOffering: { count: jest.fn().mockResolvedValue(1) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: admin.id, preference: { inApp: true } }]) },
      notification,
      riskAlert,
    };
  }

  it('does not create an alert when attendance is missing', async () => {
    const db = prisma();
    db.attendanceRecord.findMany.mockResolvedValue([]);
    const service = new AcademicRiskService(db as never, config(true) as never);
    const result = await service.analyze(admin, termId, studentId);
    expect(result.alertsCreated).toBe(0);
    expect(result.emailSent).toBe(false);
    expect(result.persistence).toBe('persisted');
    expect(db.riskAlert.create).not.toHaveBeenCalled();
    expect(db.notification.create).not.toHaveBeenCalled();
  });

  it('creates one alert and one in-app admin notification without an email delivery when thresholds are approved', async () => {
    const db = prisma();
    const service = new AcademicRiskService(db as never, config(true) as never);
    const result = await service.analyze(admin, termId, studentId);
    expect(result.thresholdApproval).toBe('approved');
    expect(result.persistence).toBe('persisted');
    expect(result.alertsCreated).toBe(1);
    expect(result.notificationsCreated).toBe(1);
    expect(db.riskAlert.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ category: 'ATTENDANCE', severity: 'HIGH', status: 'OPEN' }),
    }));
    const recommendation = JSON.parse(db.riskAlert.create.mock.calls[0][0].data.recommendation);
    expect(recommendation.thresholdApproval).toBe('approved');
    const notification = db.notification.create.mock.calls[0][0].data;
    expect(notification.emailDelivery).toBeUndefined();
    expect(notification.idempotencyKey).toBe('risk:alert-1:admin-1');
    expect(notification.alertId).toBe('alert-1');
  });

  it('runs a dry-run preview and does not persist alerts when thresholds are unapproved', async () => {
    const db = prisma();
    const service = new AcademicRiskService(db as never, config(false) as never);
    const result = await service.analyze(admin, termId, studentId);
    expect(result.thresholdApproval).toBe('pending_admin_approval');
    expect(result.persistence).toBe('dry_run');
    expect(result.alertsCreated).toBe(0);
    expect(result.notificationsCreated).toBe(0);
    expect(result.alertsWouldCreate).toBe(1);
    expect(result.notificationsWouldCreate).toBe(1);
    expect(result.analyses[0].actionable.map((reason) => reason.ruleId)).toEqual(['ATTENDANCE']);
    expect(db.riskAlert.create).not.toHaveBeenCalled();
    expect(db.notification.create).not.toHaveBeenCalled();
    expect(db.riskAlert.findFirst).toHaveBeenCalled();
  });

  it('dry-run reports zero would-create counts when an open alert already exists', async () => {
    const db = prisma({ existingAlert: { id: 'alert-existing' } });
    const service = new AcademicRiskService(db as never, config(false) as never);
    const result = await service.analyze(admin, termId, studentId);
    expect(result.persistence).toBe('dry_run');
    expect(result.alertsWouldCreate).toBe(0);
    expect(result.notificationsWouldCreate).toBe(0);
    expect(db.riskAlert.create).not.toHaveBeenCalled();
    expect(db.notification.create).not.toHaveBeenCalled();
  });

  it('does not duplicate an open alert or its notification when approved', async () => {
    const db = prisma({ existingAlert: { id: 'alert-existing' } });
    const service = new AcademicRiskService(db as never, config(true) as never);
    const result = await service.analyze(admin, termId, studentId);
    expect(result.alertsCreated).toBe(0);
    expect(db.riskAlert.create).not.toHaveBeenCalled();
    expect(db.notification.create).not.toHaveBeenCalled();
  });

  it('skips a repeated notification key when approved', async () => {
    const db = prisma();
    db.notification.findUnique.mockResolvedValue({ id: 'notice-existing' });
    const service = new AcademicRiskService(db as never, config(true) as never);
    const result = await service.analyze(admin, termId, studentId);
    expect(result.alertsCreated).toBe(1);
    expect(result.notificationsCreated).toBe(0);
    expect(db.notification.create).not.toHaveBeenCalled();
  });

  it('refuses a student and a teacher outside an assigned offering', async () => {
    const db = prisma();
    const service = new AcademicRiskService(db as never, config(true) as never);
    await expect(service.analyze(student, termId, studentId)).rejects.toBeInstanceOf(ForbiddenException);
    db.courseOffering.count.mockResolvedValue(0);
    await expect(service.analyze(teacher, termId, studentId)).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.riskAlert.create).not.toHaveBeenCalled();
  });

  it('keeps resolved history by creating a new alert instead of reopening the old row when approved', async () => {
    const db = prisma();
    db.riskAlert.findFirst.mockResolvedValue(null);
    const service = new AcademicRiskService(db as never, config(true) as never);
    await service.analyze(admin, termId, studentId);
    expect(db.riskAlert.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: { in: ['OPEN', 'ACKNOWLEDGED'] } }),
    }));
    expect(db.riskAlert.create).toHaveBeenCalled();
  });
});

describe('risk summary authorization', () => {
  it('refuses students', async () => {
    const service = new AcademicRiskService({ riskAlert: { groupBy: jest.fn() } } as never);
    await expect(service.summary(student)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('returns stored rule-alert counts for an admin', async () => {
    const groupBy = jest.fn().mockResolvedValue([{ severity: 'HIGH', status: 'OPEN', _count: 2 }]);
    const service = new AcademicRiskService({ riskAlert: { groupBy } } as never);
    const result = await service.summary(admin);
    expect(result.data.engine).toBe('Rule-Based Academic Risk Analysis');
    expect(result.data.emailEnabled).toBe(false);
    expect(result.data.openAlerts).toBe(2);
    expect(groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ category: { in: expect.arrayContaining(['ATTENDANCE']) } }),
    }));
  });
});
