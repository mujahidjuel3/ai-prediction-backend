import { evaluateActivationGate, extractModelArtifactMeta } from './model-activation.policy';

describe('model-activation.policy', () => {
  const validMeta = {
    operatingMode: 'validated_model',
    isSynthetic: false,
    institutionalApprovalsConfirmed: true,
  };

  it('extracts metadata from featureSchema and metrics without inventing approval', () => {
    const meta = extractModelArtifactMeta(
      { operatingMode: 'validated_model', isSynthetic: false },
      { institutionalApprovalsConfirmed: true },
    );
    expect(meta).toMatchObject(validMeta);
    expect(meta.malformed).toBe(false);
    expect(meta.missingFields).toEqual([]);
  });

  it('flags missing and malformed metadata', () => {
    expect(extractModelArtifactMeta(null, null).missingFields).toEqual([
      'operatingMode',
      'isSynthetic',
      'institutionalApprovalsConfirmed',
    ]);
    expect(extractModelArtifactMeta(['bad'], { isSynthetic: false }).malformed).toBe(true);
  });

  it('allows valid activation only when env and artifact approvals are present', () => {
    const ok = evaluateActivationGate({
      exists: true,
      alreadyActive: false,
      meta: extractModelArtifactMeta(validMeta, validMeta),
      envModelActivationApproved: true,
      envUniversityPolicyApproved: true,
      confirmInstitutionalActivation: true,
    });
    expect(ok).toEqual({ ok: true });
  });

  it('rejects synthetic_demo artifacts', () => {
    const result = evaluateActivationGate({
      exists: true,
      alreadyActive: false,
      meta: extractModelArtifactMeta({
        operatingMode: 'synthetic_demo',
        isSynthetic: true,
        institutionalApprovalsConfirmed: false,
      }, null),
      envModelActivationApproved: true,
      envUniversityPolicyApproved: true,
      confirmInstitutionalActivation: true,
    });
    expect(result.code).toBe('SYNTHETIC_ARTIFACT');
  });

  it('rejects missing artifact approval metadata', () => {
    const result = evaluateActivationGate({
      exists: true,
      alreadyActive: false,
      meta: extractModelArtifactMeta({
        operatingMode: 'validated_model',
        isSynthetic: false,
        institutionalApprovalsConfirmed: false,
      }, null),
      envModelActivationApproved: true,
      envUniversityPolicyApproved: true,
      confirmInstitutionalActivation: true,
    });
    expect(result.code).toBe('MISSING_ARTIFACT_APPROVAL');
  });

  it('rejects missing env approval and missing confirmation', () => {
    const base = {
      exists: true,
      alreadyActive: false,
      meta: extractModelArtifactMeta(validMeta, validMeta),
      envModelActivationApproved: false,
      envUniversityPolicyApproved: true,
      confirmInstitutionalActivation: true,
    };
    expect(evaluateActivationGate(base).code).toBe('MISSING_ENV_APPROVAL');
    expect(evaluateActivationGate({ ...base, envModelActivationApproved: true, confirmInstitutionalActivation: false }).code)
      .toBe('MISSING_CONFIRMATION');
  });

  it('rejects missing artifact and incompatible operating modes', () => {
    expect(evaluateActivationGate({
      exists: false,
      alreadyActive: false,
      meta: extractModelArtifactMeta(null, null),
      envModelActivationApproved: true,
      envUniversityPolicyApproved: true,
      confirmInstitutionalActivation: true,
    }).code).toBe('MISSING_ARTIFACT');

    expect(evaluateActivationGate({
      exists: true,
      alreadyActive: false,
      meta: extractModelArtifactMeta({
        operatingMode: 'production_prediction',
        isSynthetic: false,
        institutionalApprovalsConfirmed: true,
      }, null),
      envModelActivationApproved: true,
      envUniversityPolicyApproved: true,
      confirmInstitutionalActivation: true,
    }).code).toBe('INCOMPATIBLE_METADATA');
  });
});
