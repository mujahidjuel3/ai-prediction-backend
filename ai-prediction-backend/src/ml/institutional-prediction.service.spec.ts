import { ConflictException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import { InstitutionalPredictionService } from './institutional-prediction.service';
import type { MlClientService } from './ml-client.service';

const admin = { id: 'admin-1', email: 'admin@example.edu', role: Role.ADMIN };
const teacher = { id: 'teacher-1', email: 'teacher@example.edu', role: Role.TEACHER };
const student = { id: 'user-student', email: 'student@example.edu', role: Role.STUDENT };
const studentId = '11111111-1111-4111-8111-111111111111';

function harness(options: { activation?: boolean; integration?: boolean } = {}) {
  const prisma = {
    student: { findUnique: jest.fn(async () => ({ id: studentId })) },
    courseOffering: { count: jest.fn(async () => 1) },
    auditLog: { create: jest.fn(async () => ({ id: 'audit-1' })) },
    riskAlert: { create: jest.fn() },
  };
  const config = { get: jest.fn((key: string) => {
    if (key === 'ML_MODEL_ACTIVATION_APPROVED') return options.activation ?? false;
    if (key === 'ML_UNIVERSITY_POLICY_APPROVED') return options.activation ?? false;
    return undefined;
  }) } as unknown as ConfigService;
  const ml = {
    isIntegrationEnabled: jest.fn(() => options.integration ?? false),
    institutionalReadiness: jest.fn(),
    institutionalPredict: jest.fn(),
    institutionalTrain: jest.fn(),
    predict: jest.fn(),
  };
  const service = new InstitutionalPredictionService(prisma as never, config, ml as unknown as MlClientService);
  return { service, prisma, ml };
}

describe('institutional predictions', () => {
  it('returns insufficient data and no probability when labels are missing', async () => {
    const { service, prisma } = harness();
    const readiness = await service.readiness(admin);
    expect(readiness.data.modelStatus).toBe('insufficient_data');
    expect(readiness.data.sources.citedExtractPresent).toBe(false);
    expect(readiness.data.governance.predictionsEnabled).toBe(false);
    expect(readiness.data.governance.metrics).toBeNull();
    const result = await service.student(admin, studentId);
    expect(result.data.predictions).toHaveLength(4);
    expect(result.data.predictions.every((item) => item.probability === null && item.predictedOutcome === null)).toBe(true);
    expect(result.data.alertCreated).toBe(false);
    expect(prisma.riskAlert.create).not.toHaveBeenCalled();
  });

  it('blocks a student from another student and a teacher outside the assignment', async () => {
    const { service, ml } = harness();
    await expect(service.student(student, '22222222-2222-4222-8222-222222222222')).rejects.toBeInstanceOf(ForbiddenException);
    const outside = harness();
    outside.prisma.courseOffering.count.mockResolvedValue(0);
    await expect(outside.service.student(teacher, studentId)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.train(teacher)).rejects.toBeInstanceOf(ForbiddenException);
    expect(ml.institutionalTrain).not.toHaveBeenCalled();
    expect(ml.predict).not.toHaveBeenCalled();
  });

  it('refuses training and does not activate a model', async () => {
    const { service, prisma } = harness({ integration: true });
    await expect(service.train(admin)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.riskAlert.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'ML_TRAINING_REFUSED' }),
    }));
  });

  it('rejects an invalid ML payload and a timeout without creating an alert', async () => {
    const invalid = harness({ integration: true });
    invalid.ml.institutionalPredict.mockResolvedValue({ data: { predictions: [{ predictionTarget: 'future_gpa', modelStatus: 'insufficient_data', probability: 0.8 }] } });
    await expect(invalid.service.student(admin, studentId, 'future_gpa')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(invalid.prisma.riskAlert.create).not.toHaveBeenCalled();

    const timeout = harness({ integration: true });
    timeout.ml.institutionalPredict.mockRejectedValue(new ServiceUnavailableException('The operation was aborted'));
    await expect(timeout.service.student(admin, studentId)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(timeout.prisma.riskAlert.create).not.toHaveBeenCalled();
  });

  it('does not publish a probability while activation is unapproved', async () => {
    const { service, prisma, ml } = harness({ integration: true, activation: false });
    ml.institutionalPredict.mockResolvedValue({
      data: { predictions: [{ predictionTarget: 'future_gpa', modelStatus: 'validated', modelVersion: 'candidate', probability: 0.42, predictedOutcome: '2.8' }] },
    });
    const result = await service.student(admin, studentId, 'future_gpa');
    expect(result.data.predictions[0].probability).toBeNull();
    expect(result.data.predictions[0].modelStatus).toBe('insufficient_data');
    expect(prisma.riskAlert.create).not.toHaveBeenCalled();
  });
});
