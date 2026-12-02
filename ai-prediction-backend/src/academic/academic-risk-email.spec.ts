import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import { AcademicRiskEmailService } from './academic-risk-email.service';
import { composeRiskAlertEmail, resolveRiskEmailRecipient } from './academic-risk-email';
import type { AcademicRiskService } from './academic-risk.service';
import type { NotificationEmailService } from '../workflows/notification-email.service';

const admin = { id: 'admin-1', email: 'admin@example.edu', role: Role.ADMIN };
const teacher = { id: 'teacher-1', email: 'teacher@example.edu', role: Role.TEACHER };
const studentActor = { id: 'student-user', email: 'student@example.edu', role: Role.STUDENT };
const studentId = '11111111-1111-4111-8111-111111111111';
const termId = '22222222-2222-4222-8222-222222222222';
const alertId = '33333333-3333-4333-8333-333333333333';

function viewed(summary = 'Attendance is 70%.', classification: 'HIGH' | 'LOW' | null = 'HIGH') {
  return {
    data: {
      analysis: {
        classification,
        attendance: { present: 7, late: 0, absent: 3, excused: 1, counted: 10, attended: 7, percent: 70 },
        assessmentAverage: 48,
        gpa: 2.4,
        cgpa: null,
        reasons: classification ? [{ ruleId: 'ATTENDANCE' as const, classification, summary, metrics: {} }] : [],
        actionable: classification && classification !== 'LOW' ? [{ ruleId: 'ATTENDANCE' as const, classification, summary, metrics: {} }] : [],
        courseWeaknesses: [],
      },
      alerts: classification && classification !== 'LOW' ? [{ id: alertId, category: 'ATTENDANCE', status: 'OPEN' }] : [],
    },
  };
}

function recommendation(classification = 'HIGH', prediction = false) {
  return {
    id: alertId,
    predictionId: prediction ? 'prediction-1' : null,
    status: 'OPEN',
    recommendation: JSON.stringify({
      engine: 'Rule-Based Academic Risk Analysis',
      calculationVersion: 'RULE-ACADEMIC-RISK-v1',
      classification,
    }),
  };
}

function harness(options: { approved?: boolean; policy?: boolean; transport?: boolean; summary?: string; classification?: 'HIGH' | 'LOW' | null } = {}) {
  const flags: Record<string, unknown> = {
    ACADEMIC_RISK_THRESHOLDS_APPROVED: options.approved ?? true,
    EMAIL_POLICY_APPROVED: options.policy ?? true,
    SMTP_ENABLED: options.transport ?? true,
    EMAIL_PROVIDER: 'resend',
  };
  const student: {
    name: string;
    email: string | null;
    user: { id: string; email: string; status: string; preference: { email: boolean } } | null;
  } = {
    name: 'Rohan Ahmed',
    email: 'rohan@example.edu',
    user: { id: 'user-1', email: 'rohan@example.edu', status: 'ACTIVE', preference: { email: true } },
  };
  const prisma = {
    student: { findUnique: jest.fn(async () => student) },
    academicTerm: { findUnique: jest.fn(async () => ({ label: 'Spring 2026' })) },
    riskAlert: { findUnique: jest.fn(async () => (options.classification === null ? null : recommendation(options.classification === 'LOW' ? 'LOW' : 'HIGH'))) },
    notification: {
      findUnique: jest.fn(async () => null),
      create: jest.fn(async () => ({ id: 'notification-1' })),
    },
    auditLog: { create: jest.fn(async () => ({ id: 'audit-1' })), findMany: jest.fn(async () => []) },
    notificationEmailDelivery: { findMany: jest.fn(async () => []) },
  };
  const risk = {
    thresholdApproval: jest.fn(() => (flags.ACADEMIC_RISK_THRESHOLDS_APPROVED === true ? 'approved' : 'pending_admin_approval')),
    read: jest.fn(async () => viewed(options.summary ?? 'Attendance is 70%.', options.classification === undefined ? 'HIGH' : options.classification)),
  };
  const mail = { dispatchManualConfirmedRiskAlert: jest.fn(async () => ({ status: 'SMTP_ACCEPTED', attemptCount: 1, providerMessageId: 'resend-message-id', lastErrorCode: null, acceptedAt: new Date('2026-12-02T00:00:00.000Z') })) };
  const config = { get: (key: string) => flags[key] } as ConfigService;
  const service = new AcademicRiskEmailService(prisma as never, config, risk as unknown as AcademicRiskService, mail as unknown as NotificationEmailService);
  return { service, prisma, risk, mail, student, flags };
}

describe('manual student risk alert email', () => {
  it('lets an admin preview an eligible risk email without sending', async () => {
    const { service, prisma, mail } = harness();
    const preview = await service.preview(admin, studentId, termId);
    expect(preview.data.canSend).toBe(true);
    expect(preview.data.emailSent).toBe(false);
    expect(preview.data.recipient).toBe('rohan@example.edu');
    expect(preview.data.studentName).toBe('Rohan Ahmed');
    expect(preview.data.classification).toBe('HIGH');
    expect(preview.data.assessmentAverage).toBe(48);
    expect(preview.data.gpa).toBe(2.4);
    expect(preview.data.cgpa).toBeNull();
    expect(preview.data.subject).toContain('HIGH');
    expect(preview.data.text).toContain('Attendance is 70%.');
    expect(preview.data.text).toContain('No records available');
    expect(preview.data.alertId).toBe(alertId);
    expect(preview.data.calculationVersion).toBe('RULE-ACADEMIC-RISK-v1');
    expect(prisma.notification.create).not.toHaveBeenCalled();
    expect(mail.dispatchManualConfirmedRiskAlert).not.toHaveBeenCalled();
  });

  it('refuses preview and send for a student or a teacher', async () => {
    const { service, mail } = harness();
    await expect(service.preview(studentActor, studentId, termId)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.preview(teacher, studentId, termId)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.send(studentActor, studentId, { termId, alertId, confirm: true, previewHash: 'a'.repeat(64) }, 'confirm-key')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.send(teacher, studentId, { termId, alertId, confirm: true, previewHash: 'a'.repeat(64) }, 'confirm-key')).rejects.toBeInstanceOf(ForbiddenException);
    expect(mail.dispatchManualConfirmedRiskAlert).not.toHaveBeenCalled();
  });

  it('blocks sending while thresholds are unapproved', async () => {
    const { service, mail, prisma } = harness({ approved: false });
    const preview = await service.preview(admin, studentId, termId);
    expect(preview.data.canSend).toBe(false);
    expect(preview.data.blockReasons.join(' ')).toMatch(/pending institutional approval/);
    await expect(service.send(admin, studentId, { termId, alertId, confirm: true, previewHash: 'a'.repeat(64) }, 'confirm-key')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.notification.create).not.toHaveBeenCalled();
    expect(mail.dispatchManualConfirmedRiskAlert).not.toHaveBeenCalled();
  });

  it('blocks a missing student profile email and a missing linked account', async () => {
    const missingEmail = harness();
    missingEmail.student.email = null;
    const emailPreview = await missingEmail.service.preview(admin, studentId, termId);
    expect(emailPreview.data.canSend).toBe(false);
    expect(emailPreview.data.blockReasons.join(' ')).toMatch(/profile has no email/);

    const missingUser = harness();
    missingUser.student.user = null as never;
    const userPreview = await missingUser.service.preview(admin, studentId, termId);
    expect(userPreview.data.canSend).toBe(false);
    expect(userPreview.data.blockReasons.join(' ')).toMatch(/no linked account/);
    expect(missingUser.mail.dispatchManualConfirmedRiskAlert).not.toHaveBeenCalled();
  });

  it('blocks when there is no actionable stored rule alert', async () => {
    const { service, mail } = harness({ classification: null });
    const preview = await service.preview(admin, studentId, termId);
    expect(preview.data.canSend).toBe(false);
    expect(preview.data.blockReasons.join(' ')).toMatch(/No actionable stored rule alert/);
    expect(mail.dispatchManualConfirmedRiskAlert).not.toHaveBeenCalled();
  });

  it('sends exactly once after confirmation and does not send a duplicate idempotency key', async () => {
    const { service, mail, prisma } = harness();
    const preview = await service.preview(admin, studentId, termId);
    const sent = await service.send(admin, studentId, { termId, alertId, confirm: true, previewHash: preview.data.previewHash ?? '' }, 'confirm-key');
    expect(sent.data.duplicate).toBe(false);
    expect(sent.data.emailSent).toBe(true);
    expect(sent.data.emailDelivery?.status).toBe('SMTP_ACCEPTED');
    expect(mail.dispatchManualConfirmedRiskAlert).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'MANUAL_RISK_ALERT_EMAIL_AUTHORIZED', actorId: admin.id }),
    }));

    prisma.notification.findUnique.mockResolvedValue({ id: 'notification-1', emailDelivery: { id: 'delivery-1', status: 'SMTP_ACCEPTED', attemptCount: 1, providerMessageId: 'resend-message-id', lastErrorCode: null, acceptedAt: new Date() } } as never);
    const duplicate = await service.send(admin, studentId, { termId, alertId, confirm: true, previewHash: preview.data.previewHash ?? '' }, 'confirm-key');
    expect(duplicate.data.duplicate).toBe(true);
    expect(duplicate.data.emailSent).toBe(false);
    expect(mail.dispatchManualConfirmedRiskAlert).toHaveBeenCalledTimes(1);
  });

  it('rejects a stale preview and a prediction-linked alert', async () => {
    const stale = harness();
    const preview = await stale.service.preview(admin, studentId, termId);
    stale.risk.read.mockResolvedValue(viewed('Attendance is 60%.'));
    await expect(stale.service.send(admin, studentId, { termId, alertId, confirm: true, previewHash: preview.data.previewHash ?? '' }, 'stale-key')).rejects.toThrow(/stale/);
    expect(stale.prisma.notification.create).not.toHaveBeenCalled();

    const synthetic = harness();
    synthetic.prisma.riskAlert.findUnique.mockResolvedValue(recommendation('HIGH', true));
    const blocked = await synthetic.service.preview(admin, studentId, termId);
    expect(blocked.data.canSend).toBe(false);
    expect(blocked.data.blockReasons.join(' ')).toMatch(/linked to a prediction/);
    expect(synthetic.mail.dispatchManualConfirmedRiskAlert).not.toHaveBeenCalled();
  });

  it('blocks an opted-out recipient and records provider failure or acceptance from the mailer', async () => {
    const optedOut = harness();
    if (!optedOut.student.user) throw new Error('fixture missing linked user');
    optedOut.student.user.preference.email = false;
    const preview = await optedOut.service.preview(admin, studentId, termId);
    expect(preview.data.canSend).toBe(false);
    expect(preview.data.blockReasons.join(' ')).toMatch(/not opted in/);

    const failed = harness();
    failed.mail.dispatchManualConfirmedRiskAlert.mockResolvedValue({ status: 'FAILED', attemptCount: 1, providerMessageId: null, lastErrorCode: 'RESEND_400', acceptedAt: null } as never);
    const ready = await failed.service.preview(admin, studentId, termId);
    const result = await failed.service.send(admin, studentId, { termId, alertId, confirm: true, previewHash: ready.data.previewHash ?? '' }, 'failed-key');
    expect(result.data.emailDelivery?.status).toBe('FAILED');
    expect(result.data.emailDelivery?.lastErrorCode).toBe('RESEND_400');
    expect(result.data.emailSent).toBe(false);

    const accepted = harness();
    const acceptedPreview = await accepted.service.preview(admin, studentId, termId);
    const acceptedResult = await accepted.service.send(admin, studentId, { termId, alertId, confirm: true, previewHash: acceptedPreview.data.previewHash ?? '' }, 'accepted-key');
    expect(acceptedResult.data.emailDelivery?.status).toBe('SMTP_ACCEPTED');
    expect(acceptedResult.data.emailDelivery?.providerMessageId).toBe('resend-message-id');
  });

  it('requires both stored addresses to match before naming a recipient', () => {
    expect(resolveRiskEmailRecipient({
      profileEmail: 'profile@example.edu',
      linkedUser: { email: 'account@example.edu', status: 'ACTIVE', emailOptIn: true },
    }).ok).toBe(false);
    const content = composeRiskAlertEmail({
      studentName: 'Rohan Ahmed',
      termLabel: 'Spring 2026',
      classification: 'HIGH',
      attendance: { present: 0, late: 0, absent: 0, excused: 0, counted: 0, attended: 0, percent: null },
      assessmentAverage: null,
      gpa: null,
      cgpa: null,
      reasons: [],
      weaknesses: [],
    });
    expect(content.text).not.toMatch(/75%|65%|2\.5/);
    expect(content.text).toContain('No records available');
    expect(content.html).toContain('Academic Sentinel');
  });
});
