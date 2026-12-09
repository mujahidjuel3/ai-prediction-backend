/**
 * Production model activation rules.
 * Synthetic demo artifacts are never eligible. Approval is never invented.
 */

export type ActivatableOperatingMode = 'validated_model';

export interface ModelArtifactMeta {
  operatingMode: string | null;
  isSynthetic: boolean | null;
  institutionalApprovalsConfirmed: boolean | null;
  malformed: boolean;
  missingFields: string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readBoolean(sources: Array<Record<string, unknown> | null>, key: string): boolean | null {
  for (const source of sources) {
    if (!source || !(key in source)) continue;
    const value = source[key];
    if (typeof value === 'boolean') return value;
    return null;
  }
  return null;
}

function readString(sources: Array<Record<string, unknown> | null>, key: string): string | null {
  for (const source of sources) {
    if (!source || !(key in source)) continue;
    const value = source[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    return null;
  }
  return null;
}

/** Merge featureSchema + metrics without inventing missing approval flags. */
export function extractModelArtifactMeta(featureSchema: unknown, metrics: unknown): ModelArtifactMeta {
  const schema = asRecord(featureSchema);
  const metricBag = asRecord(metrics);
  const malformed = (featureSchema !== null && featureSchema !== undefined && !schema)
    || (metrics !== null && metrics !== undefined && !metricBag);

  const sources = [schema, metricBag];
  const operatingMode = readString(sources, 'operatingMode');
  const isSynthetic = readBoolean(sources, 'isSynthetic');
  const institutionalApprovalsConfirmed = readBoolean(sources, 'institutionalApprovalsConfirmed');

  const missingFields: string[] = [];
  if (operatingMode == null) missingFields.push('operatingMode');
  if (isSynthetic == null) missingFields.push('isSynthetic');
  if (institutionalApprovalsConfirmed == null) missingFields.push('institutionalApprovalsConfirmed');

  return {
    operatingMode,
    isSynthetic,
    institutionalApprovalsConfirmed,
    malformed,
    missingFields,
  };
}

export type ActivationRejectionCode =
  | 'MISSING_ARTIFACT'
  | 'MALFORMED_METADATA'
  | 'INCOMPATIBLE_METADATA'
  | 'SYNTHETIC_ARTIFACT'
  | 'MISSING_ARTIFACT_APPROVAL'
  | 'MISSING_ENV_APPROVAL'
  | 'MISSING_CONFIRMATION'
  | 'ALREADY_ACTIVE';

export interface ActivationGateInput {
  exists: boolean;
  alreadyActive: boolean;
  meta: ModelArtifactMeta;
  envModelActivationApproved: boolean;
  envUniversityPolicyApproved: boolean;
  confirmInstitutionalActivation: boolean;
}

export interface ActivationGateResult {
  ok: boolean;
  code?: ActivationRejectionCode;
  message?: string;
}

export function evaluateActivationGate(input: ActivationGateInput): ActivationGateResult {
  if (!input.exists) {
    return { ok: false, code: 'MISSING_ARTIFACT', message: 'Model version was not found.' };
  }
  if (!input.confirmInstitutionalActivation) {
    return {
      ok: false,
      code: 'MISSING_CONFIRMATION',
      message: 'Explicit confirmInstitutionalActivation=true is required.',
    };
  }
  if (input.meta.malformed) {
    return {
      ok: false,
      code: 'MALFORMED_METADATA',
      message: 'Model artifact metadata is malformed and cannot be activated.',
    };
  }
  if (input.meta.missingFields.length) {
    return {
      ok: false,
      code: 'INCOMPATIBLE_METADATA',
      message: `Model artifact metadata is incomplete: missing ${input.meta.missingFields.join(', ')}.`,
    };
  }
  if (input.meta.isSynthetic === true || input.meta.operatingMode === 'synthetic_demo') {
    return {
      ok: false,
      code: 'SYNTHETIC_ARTIFACT',
      message: 'Synthetic demo artifacts cannot be activated for production use.',
    };
  }
  if (input.meta.operatingMode !== 'validated_model') {
    return {
      ok: false,
      code: 'INCOMPATIBLE_METADATA',
      message: 'Only artifacts with operatingMode=validated_model can be activated.',
    };
  }
  if (input.meta.isSynthetic !== false) {
    return {
      ok: false,
      code: 'INCOMPATIBLE_METADATA',
      message: 'Model artifact must be explicitly labeled isSynthetic=false.',
    };
  }
  if (input.meta.institutionalApprovalsConfirmed !== true) {
    return {
      ok: false,
      code: 'MISSING_ARTIFACT_APPROVAL',
      message: 'Model artifact lacks institutionalApprovalsConfirmed=true metadata.',
    };
  }
  if (!input.envModelActivationApproved || !input.envUniversityPolicyApproved) {
    return {
      ok: false,
      code: 'MISSING_ENV_APPROVAL',
      message: 'ML_MODEL_ACTIVATION_APPROVED and ML_UNIVERSITY_POLICY_APPROVED must both be true.',
    };
  }
  if (input.alreadyActive) {
    return { ok: false, code: 'ALREADY_ACTIVE', message: 'Model version is already active.' };
  }
  return { ok: true };
}
