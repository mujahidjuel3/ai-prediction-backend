import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ModelActivationService } from './model-activation.service';

const actor = { id: 'admin-1', email: 'admin@example.test', role: 'ADMIN' as const };
const modelId = '11111111-1111-4111-8111-111111111111';

function config(flags: { activation?: boolean; policy?: boolean } = {}) {
  return {
    get: jest.fn((key: string) => {
      if (key === 'ML_MODEL_ACTIVATION_APPROVED') return flags.activation ?? true;
      if (key === 'ML_UNIVERSITY_POLICY_APPROVED') return flags.policy ?? true;
      return undefined;
    }),
  };
}

function prismaWith(model: Record<string, unknown> | null) {
  const update = jest.fn().mockResolvedValue({ ...(model ?? {}), active: true });
  const updateMany = jest.fn().mockResolvedValue({ count: 1 });
  const auditCreate = jest.fn().mockResolvedValue({ id: 'audit-1' });
  return {
    modelVersion: {
      findUnique: jest.fn().mockResolvedValue(model),
      update,
      updateMany,
    },
    auditLog: { create: auditCreate },
    $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => work({
      modelVersion: { update, updateMany },
      auditLog: { create: auditCreate },
    })),
  };
}

describe('ModelActivationService', () => {
  const validModel = {
    id: modelId,
    version: '20260101T000000Z-logistic_regression',
    active: false,
    artifactSha256: 'a'.repeat(64),
    targetDefinition: 'Validated next-term failure label with university approvals.',
    featureSchema: {
      operatingMode: 'validated_model',
      isSynthetic: false,
      institutionalApprovalsConfirmed: true,
      features: ['attendance'],
    },
    metrics: {
      operatingMode: 'validated_model',
      isSynthetic: false,
      institutionalApprovalsConfirmed: true,
    },
  };

  it('activates a validated non-synthetic model when approvals and confirmation are present', async () => {
    const prisma = prismaWith(validModel);
    const service = new ModelActivationService(prisma as never, config() as never);
    const result = await service.activate(actor, modelId, true);
    expect(result.activation.status).toBe('ACTIVE');
    expect(result.model.active).toBe(true);
    expect(prisma.modelVersion.updateMany).toHaveBeenCalledWith({
      where: { id: { not: modelId }, active: true },
      data: { active: false },
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'ML_MODEL_ACTIVATED' }),
    }));
  });

  it('rejects synthetic_demo artifacts', async () => {
    const prisma = prismaWith({
      ...validModel,
      featureSchema: { operatingMode: 'synthetic_demo', isSynthetic: true, institutionalApprovalsConfirmed: false },
      metrics: { operatingMode: 'synthetic_demo', isSynthetic: true, institutionalApprovalsConfirmed: false },
    });
    const service = new ModelActivationService(prisma as never, config() as never);
    await expect(service.activate(actor, modelId, true)).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects missing institutional approval metadata', async () => {
    const prisma = prismaWith({
      ...validModel,
      featureSchema: { operatingMode: 'validated_model', isSynthetic: false, institutionalApprovalsConfirmed: false },
      metrics: { operatingMode: 'validated_model', isSynthetic: false, institutionalApprovalsConfirmed: false },
    });
    const service = new ModelActivationService(prisma as never, config() as never);
    await expect(service.activate(actor, modelId, true)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects missing env approval gates', async () => {
    const prisma = prismaWith(validModel);
    const service = new ModelActivationService(prisma as never, config({ activation: false, policy: true }) as never);
    await expect(service.activate(actor, modelId, true)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects invalid metadata and missing confirmation', async () => {
    const malformed = prismaWith({
      ...validModel,
      featureSchema: ['not-an-object'],
      metrics: { operatingMode: 'validated_model', isSynthetic: false, institutionalApprovalsConfirmed: true },
    });
    await expect(new ModelActivationService(malformed as never, config() as never).activate(actor, modelId, true))
      .rejects.toBeInstanceOf(BadRequestException);

    const incomplete = prismaWith({
      ...validModel,
      featureSchema: { features: ['attendance'] },
      metrics: {},
    });
    await expect(new ModelActivationService(incomplete as never, config() as never).activate(actor, modelId, true))
      .rejects.toBeInstanceOf(BadRequestException);

    const prisma = prismaWith(validModel);
    await expect(new ModelActivationService(prisma as never, config() as never).activate(actor, modelId, false))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a missing artifact and an already-active model', async () => {
    const missing = prismaWith(null);
    await expect(new ModelActivationService(missing as never, config() as never).activate(actor, modelId, true))
      .rejects.toBeInstanceOf(NotFoundException);

    const active = prismaWith({ ...validModel, active: true });
    await expect(new ModelActivationService(active as never, config() as never).activate(actor, modelId, true))
      .rejects.toBeInstanceOf(ConflictException);
  });
});
