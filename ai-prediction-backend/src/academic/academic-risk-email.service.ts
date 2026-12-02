import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, Role } from '@prisma/client';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../prisma/prisma.module';
import { NotificationEmailService } from '../workflows/notification-email.service';
import { AcademicRiskService } from './academic-risk.service';
import { RISK_CALCULATION_VERSION } from './academic-risk';
import { composeRiskAlertEmail, resolveRiskEmailRecipient, riskEmailFingerprint } from './academic-risk-email';

const RULES = ['ATTENDANCE', 'ASSESSMENT', 'TERM_GPA', 'CGPA', 'FAILED_COURSE'];

@Injectable()
export class AcademicRiskEmailService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly risk: AcademicRiskService,
    private readonly mail: NotificationEmailService,
  ) {}

  async preview(actor: AuthUser, studentId: string, termId?: string) {
    this.assertAdmin(actor);
    if (!termId) throw new BadRequestException('termId is required');
    return { data: await this.compose(studentId, termId) };
  }

  async send(actor: AuthUser, studentId: string, input: { termId: string; alertId: string; confirm: boolean; previewHash: string }, idempotencyKey?: string) {
    this.assertAdmin(actor);
    if (input.confirm !== true) throw new BadRequestException('Explicit confirmation is required');
    if (!idempotencyKey || !/^[A-Za-z0-9._:-]{8,100}$/.test(idempotencyKey)) {
      throw new BadRequestException('Provide an Idempotency-Key of 8 to 100 safe characters');
    }
    const preview = await this.compose(studentId, input.termId);
    if (!preview.canSend || !preview.previewHash || preview.alertId !== input.alertId) {
      throw new ConflictException(preview.blockReasons[0] ?? 'This risk alert email cannot be sent');
    }
    if (preview.previewHash !== input.previewHash) throw new ConflictException('The preview is stale. Review the current academic records before sending.');
    if (!preview.recipientUserId || !preview.alertId || !preview.subject || !preview.text || !preview.html) {
      throw new ConflictException('This risk alert email cannot be sent');
    }
    const storedKey = `manual-risk:${idempotencyKey}`;
    const existing = await this.findDelivery(storedKey);
    if (existing) return { data: { notificationId: existing.id, emailDelivery: existing.emailDelivery, duplicate: true, emailSent: false } };

    let notification: { id: string };
    try {
      notification = await this.prisma.notification.create({
        data: {
          recipientId: preview.recipientUserId,
          alertId: preview.alertId,
          title: preview.subject,
          message: preview.text.slice(0, 1000),
          idempotencyKey: storedKey,
          inAppVisible: false,
          emailDelivery: { create: { status: 'PENDING' } },
        },
        select: { id: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const duplicate = await this.findDelivery(storedKey);
        if (duplicate) return { data: { notificationId: duplicate.id, emailDelivery: duplicate.emailDelivery, duplicate: true, emailSent: false } };
      }
      throw error;
    }
    await this.prisma.auditLog.create({
      data: {
        actorId: actor.id,
        action: 'MANUAL_RISK_ALERT_EMAIL_AUTHORIZED',
        entityType: 'Notification',
        entityId: notification.id,
        changes: {
          studentId,
          alertId: preview.alertId,
          recipient: preview.recipient,
          subject: preview.subject,
          provider: this.config.get<string>('EMAIL_PROVIDER') ?? 'smtp',
          idempotencyKey: storedKey,
          calculationVersion: RISK_CALCULATION_VERSION,
          confirmedBy: actor.id,
        },
      },
    });
    const emailDelivery = await this.mail.dispatchManualConfirmedRiskAlert(notification.id, {
      subject: preview.subject,
      text: preview.text,
      html: preview.html,
    });
    return { data: { notificationId: notification.id, emailDelivery, duplicate: false, emailSent: emailDelivery.status === 'SMTP_ACCEPTED' } };
  }

  private findDelivery(storedKey: string) {
    return this.prisma.notification.findUnique({
      where: { idempotencyKey: storedKey },
      include: { emailDelivery: { select: { id: true, status: true, attemptCount: true, providerMessageId: true, lastErrorCode: true, acceptedAt: true } } },
    });
  }

  async history(actor: AuthUser) {
    this.assertAdmin(actor);
    const rows = await this.prisma.notificationEmailDelivery.findMany({
      where: { notification: { alertId: { not: null }, idempotencyKey: { startsWith: 'manual-risk:' } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true, status: true, attemptCount: true, providerMessageId: true, lastErrorCode: true, acceptedAt: true, createdAt: true,
        notification: {
          select: {
            id: true, title: true, idempotencyKey: true,
            recipient: { select: { email: true, name: true } },
            alert: { select: { id: true, studentId: true, term: { select: { label: true } }, student: { select: { name: true, studentNumber: true } } } },
          },
        },
      },
    });
    const notificationIds = rows.map((row) => row.notification.id);
    const audits = notificationIds.length === 0 ? [] : await this.prisma.auditLog.findMany({
      where: {
        OR: [
          { entityType: 'Notification', entityId: { in: notificationIds }, action: 'MANUAL_RISK_ALERT_EMAIL_AUTHORIZED' },
          { entityType: 'NotificationEmailDelivery', entityId: { in: notificationIds } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 400,
      select: { id: true, action: true, entityId: true, actorId: true, createdAt: true },
    });
    return {
      data: rows.map((row) => ({
        ...row,
        audits: audits.filter((audit) => audit.entityId === row.notification.id),
      })),
      disclaimer: 'SMTP_ACCEPTED means the provider accepted the message. It does not confirm inbox delivery.',
    };
  }

  private assertAdmin(actor: AuthUser) {
    if (actor.role !== Role.ADMIN) throw new ForbiddenException('Only an administrator can preview or send a student risk alert email');
  }

  private async compose(studentId: string, termId: string) {
    const blockReasons: string[] = [];
    if (this.risk.thresholdApproval() !== 'approved') blockReasons.push('Risk thresholds are still pending institutional approval.');
    const policyApproved = this.config.get<boolean>('EMAIL_POLICY_APPROVED') === true;
    const transportEnabled = this.config.get<boolean>('SMTP_ENABLED') === true;
    if (!policyApproved || !transportEnabled) blockReasons.push('Email policy does not permit delivery.');
    const admin = { id: 'preview', email: 'preview@academic-sentinel.invalid', role: Role.ADMIN } as const;
    const viewed = await this.risk.read(admin, studentId, termId);
    const alert = viewed.data.alerts.find((item) => RULES.includes(item.category) && (item.status === 'OPEN' || item.status === 'ACKNOWLEDGED'));
    const stored = alert ? await this.prisma.riskAlert.findUnique({
      where: { id: alert.id },
      select: { id: true, predictionId: true, recommendation: true, status: true },
    }) : null;
    const classification = this.classification(stored?.recommendation ?? null);
    const liveClassification = viewed.data.analysis.classification;
    if (stored?.predictionId) blockReasons.push('This alert is linked to a prediction and cannot be sent as a rule-based notice.');
    if (!stored || !classification || liveClassification !== classification) blockReasons.push('No actionable stored rule alert is available.');
    const student = await this.prisma.student.findUnique({
      where: { id: studentId },
      select: { name: true, email: true, user: { select: { id: true, email: true, status: true, preference: { select: { email: true } } } } },
    });
    const recipient = resolveRiskEmailRecipient({
      profileEmail: student?.email ?? null,
      linkedUser: student?.user ? { email: student.user.email, status: student.user.status, emailOptIn: student.user.preference?.email ?? null } : null,
    });
    if (!recipient.ok) blockReasons.push(recipient.reason);
    const term = await this.prisma.academicTerm.findUnique({ where: { id: termId }, select: { label: true } });
    const content = stored && classification && term ? composeRiskAlertEmail({
      studentName: student?.name ?? 'Student',
      termLabel: term.label,
      classification,
      attendance: viewed.data.analysis.attendance,
      assessmentAverage: viewed.data.analysis.assessmentAverage,
      gpa: viewed.data.analysis.gpa,
      cgpa: viewed.data.analysis.cgpa,
      reasons: viewed.data.analysis.actionable.map((reason) => ({ ruleId: reason.ruleId, summary: reason.summary })),
      weaknesses: viewed.data.analysis.courseWeaknesses,
    }) : null;
    const previewHash = content && recipient.ok && stored && classification && blockReasons.length === 0
      ? riskEmailFingerprint({ alertId: stored.id, recipient: recipient.email, classification, subject: content.subject, text: content.text })
      : null;
    return {
      canSend: blockReasons.length === 0 && Boolean(previewHash),
      blockReasons,
      thresholdApproval: this.risk.thresholdApproval(),
      emailSent: false,
      studentName: student?.name ?? null,
      recipient: recipient.ok ? recipient.email : null,
      recipientUserId: student?.user?.id ?? null,
      termLabel: term?.label ?? null,
      classification,
      attendance: viewed.data.analysis.attendance,
      assessmentAverage: viewed.data.analysis.assessmentAverage,
      gpa: viewed.data.analysis.gpa,
      cgpa: viewed.data.analysis.cgpa,
      reasons: viewed.data.analysis.reasons,
      weaknesses: viewed.data.analysis.courseWeaknesses,
      subject: content?.subject ?? null,
      text: content?.text ?? null,
      html: content?.html ?? null,
      alertId: stored?.id ?? null,
      calculationVersion: RISK_CALCULATION_VERSION,
      previewHash,
    };
  }

  private classification(recommendation: string | null): string | null {
    if (!recommendation) return null;
    try {
      const parsed = JSON.parse(recommendation) as { engine?: string; calculationVersion?: string; classification?: string };
      if (parsed.engine !== 'Rule-Based Academic Risk Analysis' || parsed.calculationVersion !== RISK_CALCULATION_VERSION) return null;
      return parsed.classification === 'MEDIUM' || parsed.classification === 'HIGH' || parsed.classification === 'CRITICAL' ? parsed.classification : null;
    } catch {
      return null;
    }
  }
}
