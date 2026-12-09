import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.module';

type RiskBand = 'RISK_FREE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

@Injectable()
export class ScoreRiskAnalysisService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(ConfigService) private readonly config?: ConfigService,
  ) {}

  thresholdApproval(): 'approved' | 'pending_admin_approval' {
    return this.config?.get<boolean>('ACADEMIC_RISK_THRESHOLDS_APPROVED') === true
      ? 'approved'
      : 'pending_admin_approval';
  }

  private classify(score: number): RiskBand {
    if (score >= 80) return 'RISK_FREE';
    if (score >= 65) return 'LOW';
    if (score >= 50) return 'MEDIUM';
    if (score >= 40) return 'HIGH';
    return 'CRITICAL';
  }

  async run(termId: string, actorId: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(termId)) {
      throw new BadRequestException('A valid termId UUID is required.');
    }

    const term = await this.prisma.academicTerm.findUnique({
      where: { id: termId },
      select: { id: true, code: true, label: true },
    });

    if (!term) throw new NotFoundException('Academic term not found.');

    const scores = await this.prisma.assessmentScore.findMany({
      where: {
        assessment: { offering: { termId } },
        score: { not: null },
      },
      select: {
        studentId: true,
        score: true,
        student: {
          select: { id: true, studentNumber: true, name: true, status: true },
        },
        assessment: {
          select: { maxScore: true, name: true },
        },
      },
    });

    const grouped = new Map<string, {
      student: { id: string; studentNumber: string; name: string; status: string };
      percentages: number[];
    }>();

    let invalidScores = 0;

    for (const row of scores) {
      const obtained = Number(row.score);
      const maximum = Number(row.assessment.maxScore);

      if (
        !Number.isFinite(obtained) ||
        !Number.isFinite(maximum) ||
        maximum <= 0 ||
        obtained < 0 ||
        obtained > maximum
      ) {
        invalidScores++;
        continue;
      }

      if (row.student.status !== 'ACTIVE') continue;

      const entry = grouped.get(row.studentId) ?? {
        student: row.student,
        percentages: [],
      };

      entry.percentages.push((obtained / maximum) * 100);
      grouped.set(row.studentId, entry);
    }

    const results = [...grouped.values()].map((entry) => {
      const average =
        entry.percentages.reduce((sum, value) => sum + value, 0) /
        entry.percentages.length;

      const rounded = Math.round(average * 100) / 100;

      return {
        student: entry.student,
        average: rounded,
        assessmentCount: entry.percentages.length,
        riskBand: this.classify(rounded),
      };
    });

    const approval = this.thresholdApproval();
    const alertCandidates = results.filter((result) => result.average < 50);

    if (approval !== 'approved') {
      await this.prisma.auditLog.create({
        data: {
          actorId,
          action: 'SCORE_BASED_RISK_ANALYSIS_DRY_RUN',
          entityType: 'AcademicTerm',
          entityId: termId,
          changes: {
            source: 'AssessmentScore',
            termCode: term.code,
            totalScoreRecords: scores.length,
            studentsAnalyzed: results.length,
            invalidScores,
            alertsWouldCreate: alertCandidates.length,
            persistence: 'dry_run',
            thresholdApproval: approval,
            method: 'equal-weighted average of normalized assessment percentages',
            thresholds: {
              riskFree: '80-100',
              low: '65-79.99',
              medium: '50-64.99',
              high: '40-49.99',
              critical: '0-39.99',
              alertBelow: 50,
            },
          },
        },
      });

      return {
        term,
        methodology: 'SCORE_BASED_ASSESSMENT_NOT_ML_PREDICTION',
        source: 'AssessmentScore',
        thresholdApproval: approval,
        persistence: 'dry_run' as const,
        summary: {
          totalScoreRecords: scores.length,
          studentsAnalyzed: results.length,
          invalidScores,
          riskFree: results.filter((r) => r.riskBand === 'RISK_FREE').length,
          low: results.filter((r) => r.riskBand === 'LOW').length,
          medium: results.filter((r) => r.riskBand === 'MEDIUM').length,
          high: results.filter((r) => r.riskBand === 'HIGH').length,
          critical: results.filter((r) => r.riskBand === 'CRITICAL').length,
          alertsCreated: 0,
          alertsUpdated: 0,
          notificationsCreated: 0,
          alertsWouldCreate: alertCandidates.length,
        },
        students: results,
        message: 'Thresholds are pending admin approval. Score-risk analysis ran as a dry-run preview; RiskAlert and Notification rows were not persisted.',
        disclaimer:
          'Score-based assessment only. It does not represent a validated ML prediction. ' +
          'No alerts were persisted because risk thresholds are pending admin approval. No automated email was sent.',
      };
    }

    const admins = await this.prisma.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE' },
      select: {
        id: true,
        preference: { select: { inApp: true } },
      },
    });

    let alertsCreated = 0;
    let alertsUpdated = 0;
    let notificationsCreated = 0;

    for (const result of alertCandidates) {
      const critical = result.average < 40;
      const category = critical ? 'SCORE_CRITICAL' : 'SCORE_HIGH';

      const reason =
        `Score-based academic risk assessment: average ${result.average}% ` +
        `from ${result.assessmentCount} graded assessments. ` +
        `Risk category: ${result.riskBand}. Source assessment records are used as stored; ` +
        `this is not an ML prediction.`;

      const recommendation = critical
        ? 'Urgent academic review recommended. Verify marks and arrange individual academic support.'
        : 'Academic review recommended. Identify weak subjects and arrange targeted support.';

      const existing = await this.prisma.riskAlert.findFirst({
        where: {
          studentId: result.student.id,
          termId,
          category,
          status: { in: ['OPEN', 'ACKNOWLEDGED'] },
        },
        select: { id: true },
      });

      const alert = existing
        ? await this.prisma.riskAlert.update({
            where: { id: existing.id },
            data: { reason, recommendation, severity: 'HIGH' },
          })
        : await this.prisma.riskAlert.create({
            data: {
              studentId: result.student.id,
              termId,
              category,
              severity: 'HIGH',
              reason,
              recommendation,
            },
          });

      if (existing) alertsUpdated++;
      else alertsCreated++;

      const recipients = admins.filter((admin) => admin.preference?.inApp !== false);

      if (recipients.length) {
        const created = await this.prisma.notification.createMany({
          data: recipients.map((admin) => ({
            recipientId: admin.id,
            alertId: alert.id,
            title: critical
              ? `Critical academic risk: ${result.student.name}`
              : `High academic risk: ${result.student.name}`,
            message:
              `${result.student.studentNumber} — ${result.average}% average. ` +
              `${result.riskBand} risk. Please review the student alert.`,
            idempotencyKey: `score-risk:${alert.id}:${admin.id}`,
            inAppVisible: true,
          })),
          skipDuplicates: true,
        });

        notificationsCreated += created.count;
      }
    }

    await this.prisma.auditLog.create({
      data: {
        actorId,
        action: 'SCORE_BASED_RISK_ANALYSIS',
        entityType: 'AcademicTerm',
        entityId: termId,
        changes: {
          source: 'AssessmentScore',
          termCode: term.code,
          totalScoreRecords: scores.length,
          studentsAnalyzed: results.length,
          invalidScores,
          alertsCreated,
          alertsUpdated,
          notificationsCreated,
          persistence: 'persisted',
          thresholdApproval: approval,
          method: 'equal-weighted average of normalized assessment percentages',
          thresholds: {
            riskFree: '80-100',
            low: '65-79.99',
            medium: '50-64.99',
            high: '40-49.99',
            critical: '0-39.99',
            alertBelow: 50,
          },
        },
      },
    });

    return {
      term,
      methodology: 'SCORE_BASED_ASSESSMENT_NOT_ML_PREDICTION',
      source: 'AssessmentScore',
      thresholdApproval: approval,
      persistence: 'persisted' as const,
      summary: {
        totalScoreRecords: scores.length,
        studentsAnalyzed: results.length,
        invalidScores,
        riskFree: results.filter((r) => r.riskBand === 'RISK_FREE').length,
        low: results.filter((r) => r.riskBand === 'LOW').length,
        medium: results.filter((r) => r.riskBand === 'MEDIUM').length,
        high: results.filter((r) => r.riskBand === 'HIGH').length,
        critical: results.filter((r) => r.riskBand === 'CRITICAL').length,
        alertsCreated,
        alertsUpdated,
        notificationsCreated,
      },
      students: results,
      disclaimer:
        'Score-based assessment only. It does not represent a validated ML prediction. ' +
        'No automated email was sent.',
    };
  }
}
