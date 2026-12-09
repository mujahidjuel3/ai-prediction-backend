import { ScoreRiskAnalysisService } from './score-risk-analysis.service';

const termId = '11111111-1111-4111-8111-111111111111';
const actorId = 'admin-1';

function config(approved: boolean) {
  return { get: jest.fn((key: string) => (key === 'ACADEMIC_RISK_THRESHOLDS_APPROVED' ? approved : undefined)) };
}

function prisma() {
  return {
    academicTerm: {
      findUnique: jest.fn().mockResolvedValue({ id: termId, code: 'FALL26', label: 'Fall 2026' }),
    },
    assessmentScore: {
      findMany: jest.fn().mockResolvedValue([
        {
          studentId: 'student-1',
          score: 30,
          student: { id: 'student-1', studentNumber: 'S1', name: 'At Risk', status: 'ACTIVE' },
          assessment: { maxScore: 100, name: 'Quiz 1' },
        },
        {
          studentId: 'student-2',
          score: 90,
          student: { id: 'student-2', studentNumber: 'S2', name: 'Safe', status: 'ACTIVE' },
          assessment: { maxScore: 100, name: 'Quiz 1' },
        },
      ]),
    },
    user: {
      findMany: jest.fn().mockResolvedValue([{ id: actorId, preference: { inApp: true } }]),
    },
    riskAlert: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'alert-1' }),
      update: jest.fn(),
    },
    notification: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    auditLog: {
      create: jest.fn().mockResolvedValue({ id: 'audit-1' }),
    },
  };
}

describe('ScoreRiskAnalysisService threshold approval gate', () => {
  it('persists alerts when thresholds are approved', async () => {
    const db = prisma();
    const service = new ScoreRiskAnalysisService(db as never, config(true) as never);
    const result = await service.run(termId, actorId);
    expect(result.thresholdApproval).toBe('approved');
    expect(result.persistence).toBe('persisted');
    expect(result.summary.alertsCreated).toBe(1);
    expect(result.summary.notificationsCreated).toBe(1);
    expect(db.riskAlert.create).toHaveBeenCalled();
    expect(db.notification.createMany).toHaveBeenCalled();
    expect(db.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'SCORE_BASED_RISK_ANALYSIS' }),
    }));
  });

  it('dry-runs without persisting alerts when thresholds are unapproved', async () => {
    const db = prisma();
    const service = new ScoreRiskAnalysisService(db as never, config(false) as never);
    const result = await service.run(termId, actorId);
    expect(result.thresholdApproval).toBe('pending_admin_approval');
    expect(result.persistence).toBe('dry_run');
    expect(result.summary.alertsCreated).toBe(0);
    expect(result.summary.notificationsCreated).toBe(0);
    expect(result.summary.alertsWouldCreate).toBe(1);
    expect(result.students).toHaveLength(2);
    expect(db.riskAlert.create).not.toHaveBeenCalled();
    expect(db.riskAlert.update).not.toHaveBeenCalled();
    expect(db.notification.createMany).not.toHaveBeenCalled();
    expect(db.user.findMany).not.toHaveBeenCalled();
    expect(db.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'SCORE_BASED_RISK_ANALYSIS_DRY_RUN' }),
    }));
  });
});
