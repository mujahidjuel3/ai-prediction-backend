import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../prisma/prisma.module';
import { evaluateActivationGate, extractModelArtifactMeta } from './model-activation.policy';

@Injectable()
export class ModelActivationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async activate(actor: AuthUser, modelVersionId: string, confirmInstitutionalActivation: boolean) {
    const model = await this.prisma.modelVersion.findUnique({ where: { id: modelVersionId } });
    const meta = model
      ? extractModelArtifactMeta(model.featureSchema, model.metrics)
      : extractModelArtifactMeta(null, null);

    const gate = evaluateActivationGate({
      exists: Boolean(model),
      alreadyActive: Boolean(model?.active),
      meta,
      envModelActivationApproved: this.config.get<boolean>('ML_MODEL_ACTIVATION_APPROVED') === true,
      envUniversityPolicyApproved: this.config.get<boolean>('ML_UNIVERSITY_POLICY_APPROVED') === true,
      confirmInstitutionalActivation: confirmInstitutionalActivation === true,
    });

    if (!gate.ok) {
      this.throwForGate(gate.code!, gate.message!);
    }

    const activated = await this.prisma.$transaction(async (tx) => {
      // Deactivate every other ModelVersion so only one production-active row remains.
      // Demo workflow may re-activate a synthetic row later; that path stays separate.
      await tx.modelVersion.updateMany({
        where: { id: { not: modelVersionId }, active: true },
        data: { active: false },
      });

      const saved = await tx.modelVersion.update({
        where: { id: modelVersionId },
        data: { active: true },
      });

      await tx.auditLog.create({
        data: {
          actorId: actor.id,
          action: 'ML_MODEL_ACTIVATED',
          entityType: 'ModelVersion',
          entityId: saved.id,
          changes: {
            version: saved.version,
            operatingMode: meta.operatingMode,
            isSynthetic: meta.isSynthetic,
            institutionalApprovalsConfirmed: meta.institutionalApprovalsConfirmed,
          } as Prisma.InputJsonValue,
        },
      });

      return saved;
    });

    return {
      model: activated,
      activation: {
        status: 'ACTIVE' as const,
        operatingMode: meta.operatingMode,
        isSynthetic: false,
        institutionalApprovalsConfirmed: true,
      },
      message: 'Validated non-synthetic model activated. Synthetic demo workflows remain separate.',
    };
  }

  private throwForGate(code: string, message: string): never {
    if (code === 'MISSING_ARTIFACT') throw new NotFoundException({ code, message });
    if (code === 'ALREADY_ACTIVE') throw new ConflictException({ code, message });
    if (code === 'MISSING_CONFIRMATION' || code === 'MALFORMED_METADATA' || code === 'INCOMPATIBLE_METADATA') {
      throw new BadRequestException({ code, message });
    }
    throw new ForbiddenException({ code, message });
  }
}
