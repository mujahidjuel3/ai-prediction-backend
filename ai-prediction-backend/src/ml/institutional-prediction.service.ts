import { ConflictException, ForbiddenException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnrollmentStatus, Role } from '@prisma/client';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../prisma/prisma.module';
import {
  INSTITUTIONAL_PREDICTION_MESSAGE,
  INSTITUTIONAL_TARGETS,
  LOCAL_INSTITUTIONAL_READINESS,
  localGovernance,
  unavailableInstitutionalPrediction,
  type InstitutionalTarget,
} from './institutional-prediction';
import { MlClientService } from './ml-client.service';

interface RemotePrediction {
  modelStatus?: unknown;
  modelVersion?: unknown;
  predictionTarget?: unknown;
  predictedOutcome?: unknown;
  probability?: unknown;
  confidence?: unknown;
  explanation?: unknown;
  topFactors?: unknown;
  dataQuality?: { missingFeatures?: unknown };
  generatedAt?: unknown;
}

@Injectable()
export class InstitutionalPredictionService {
  private readonly logger = new Logger(InstitutionalPredictionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly ml: MlClientService,
  ) {}

  async readiness(actor: AuthUser) {
    if (actor.role === Role.STUDENT) throw new ForbiddenException('Dataset readiness is limited to administrators and teachers');
    const report = await this.loadReadiness();
    return {
      data: {
        ...report,
        governance: localGovernance(this.activationApproved()),
        disclaimer: INSTITUTIONAL_PREDICTION_MESSAGE,
        separateFromRuleRisk: true,
      },
    };
  }

  async student(actor: AuthUser, studentId: string, target?: string) {
    await this.assertCanRead(actor, studentId);
    const selected = this.targets(target);
    const report = LOCAL_INSTITUTIONAL_READINESS;
    const remote = await this.loadRemotePredictions(studentId, target);
    const predictions = selected.map((item) => this.publish(item, studentId, remote, report.targets.find((row) => row.predictionTarget === item)?.missing ?? []));
    await this.audit(actor, 'ML_PREDICTION_READ', studentId, { targets: selected, modelStatus: predictions.map((item) => item.modelStatus) });
    this.logger.log({ event: 'institutional_prediction_read', modelStatus: 'insufficient_or_unavailable', targetCount: predictions.length });
    return { data: { disclaimer: INSTITUTIONAL_PREDICTION_MESSAGE, predictions, emailSent: false, alertCreated: false } };
  }

  async train(actor: AuthUser) {
    if (actor.role !== Role.ADMIN) throw new ForbiddenException('Only an administrator can request institutional training');
    if (this.ml.isIntegrationEnabled()) {
      try {
        await this.ml.institutionalTrain();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'ML service unavailable';
        if (!/409|INSUFFICIENT|unavailable|fetch failed|aborted/i.test(message)) throw error;
      }
    }
    await this.audit(actor, 'ML_TRAINING_REFUSED', 'institutional-dataset', { modelStatus: 'insufficient_data', activated: false });
    this.logger.log({ event: 'institutional_training_refused', modelStatus: 'insufficient_data' });
    throw new ConflictException({
      code: 'INSUFFICIENT_DATA',
      message: 'Institutional training was not started. Required outcome labels are not in the workspace dataset.',
      readiness: LOCAL_INSTITUTIONAL_READINESS,
      modelActivated: false,
    });
  }

  private activationApproved(): boolean {
    return this.config.get<boolean>('ML_MODEL_ACTIVATION_APPROVED') === true
      && this.config.get<boolean>('ML_UNIVERSITY_POLICY_APPROVED') === true;
  }

  private targets(target?: string): InstitutionalTarget[] {
    if (!target) return [...INSTITUTIONAL_TARGETS];
    if (!INSTITUTIONAL_TARGETS.includes(target as InstitutionalTarget)) {
      throw new ConflictException('Unknown prediction target');
    }
    return [target as InstitutionalTarget];
  }

  private async loadReadiness(): Promise<typeof LOCAL_INSTITUTIONAL_READINESS> {
    if (!this.ml.isIntegrationEnabled()) return LOCAL_INSTITUTIONAL_READINESS;
    try {
      const body = await this.ml.institutionalReadiness() as { data?: typeof LOCAL_INSTITUTIONAL_READINESS };
      const data = body?.data;
      if (data && (data.modelStatus === 'insufficient_data' || data.modelStatus === 'validated') && data.sources && Array.isArray(data.targets)) {
        return data;
      }
    } catch (error) {
      this.logger.warn({ event: 'institutional_readiness_fallback', reason: error instanceof Error ? error.name : 'unavailable' });
    }
    return LOCAL_INSTITUTIONAL_READINESS;
  }

  private async loadRemotePredictions(studentId: string, target?: string): Promise<RemotePrediction[]> {
    if (!this.ml.isIntegrationEnabled()) return [];
    try {
      const body = await this.ml.institutionalPredict(studentId, target) as { data?: { predictions?: RemotePrediction[] } };
      return Array.isArray(body?.data?.predictions) ? body.data.predictions : [];
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException('ML service unavailable');
    }
  }

  private publish(target: InstitutionalTarget, studentId: string, remote: RemotePrediction[], missing: string[]) {
    const row = remote.find((item) => item.predictionTarget === target);
    if (row && row.modelStatus === 'insufficient_data' && row.probability != null) {
      throw new ServiceUnavailableException('Invalid ML response');
    }
    if (row?.modelStatus === 'validated' && this.activationApproved() && typeof row.probability === 'number' && typeof row.modelVersion === 'string') {
      return {
        modelStatus: 'validated' as const,
        modelVersion: row.modelVersion,
        predictionTarget: target,
        studentId,
        predictedOutcome: typeof row.predictedOutcome === 'string' ? row.predictedOutcome : null,
        probability: row.probability,
        confidence: typeof row.confidence === 'number' ? row.confidence : null,
        explanation: Array.isArray(row.explanation) ? row.explanation.filter((item): item is string => typeof item === 'string') : [],
        topFactors: Array.isArray(row.topFactors) ? row.topFactors.filter((item): item is string => typeof item === 'string') : [],
        dataQuality: { status: 'sufficient' as const, missingFeatures: [] as string[] },
        generatedAt: typeof row.generatedAt === 'string' ? row.generatedAt : null,
      };
    }
    return unavailableInstitutionalPrediction(target, studentId, missing);
  }

  private async assertCanRead(actor: AuthUser, studentId: string) {
    if (actor.role === Role.STUDENT) {
      const own = await this.prisma.student.findUnique({ where: { userId: actor.id }, select: { id: true } });
      if (!own || own.id !== studentId) throw new ForbiddenException('Students can read only their own prediction status');
      return;
    }
    if (actor.role === Role.TEACHER) {
      const assigned = await this.prisma.courseOffering.count({
        where: { teacher: { userId: actor.id }, enrollments: { some: { studentId, status: EnrollmentStatus.ENROLLED } } },
      });
      if (!assigned) throw new ForbiddenException('Prediction status is outside assigned courses');
      return;
    }
    if (actor.role !== Role.ADMIN) throw new ForbiddenException('Prediction status is not available for this role');
  }

  private audit(actor: AuthUser, action: string, entityId: string, changes: { targets?: string[]; modelStatus: string | string[]; activated?: boolean }) {
    return this.prisma.auditLog.create({
      data: { actorId: actor.id, action, entityType: 'InstitutionalPrediction', entityId, changes },
    });
  }
}
