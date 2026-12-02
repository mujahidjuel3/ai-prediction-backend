export const INSTITUTIONAL_PREDICTION_MESSAGE =
  'AI/ML model is not available yet. Validated historical academic data is required before predictions can be generated.';

export const INSTITUTIONAL_TARGETS = [
  'next_semester_course_failure',
  'academic_performance_decline',
  'student_dropout_risk',
  'future_gpa',
] as const;

export type InstitutionalTarget = (typeof INSTITUTIONAL_TARGETS)[number];

const MISSING: Record<InstitutionalTarget, string[]> = {
  next_semester_course_failure: ['later-term failing course labels', 'prior marks or GPA before the cutoff'],
  academic_performance_decline: ['paired GPA values across two terms'],
  student_dropout_risk: ['explicit dropout or continuation labels'],
  future_gpa: ['held-out next-term GPA labels', 'prior academic features'],
};

/** File audit of this workspace. The cited 103-student mark extract is not present. */
export const LOCAL_INSTITUTIONAL_READINESS = {
  modelStatus: 'insufficient_data' as const,
  sources: {
    rosterRows: 10,
    catalogCourses: 81,
    markRows: 0,
    attendanceRows: 0,
    priorGpaRows: 0,
    laterGpaLabels: 0,
    laterFailureLabels: 0,
    dropoutLabels: 0,
    distinctTerms: 0,
    syntheticRowsExcluded: 200,
    citedExtractPresent: false,
  },
  targets: INSTITUTIONAL_TARGETS.map((predictionTarget) => ({
    predictionTarget,
    modelStatus: 'insufficient_data' as const,
    missing: MISSING[predictionTarget],
  })),
  note: 'Counts come from files in this workspace. Missing labels are not filled in. Synthetic demo rows are excluded.',
};

export function unavailableInstitutionalPrediction(target: string, studentId: string, missing: string[] = []) {
  return {
    modelStatus: 'insufficient_data' as const,
    modelVersion: null,
    predictionTarget: target,
    studentId,
    predictedOutcome: null,
    probability: null,
    confidence: null,
    explanation: [] as string[],
    topFactors: [] as string[],
    dataQuality: { status: 'insufficient' as const, missingFeatures: missing },
    generatedAt: null,
  };
}

export function localGovernance(activationApproved: boolean) {
  return {
    datasetPrepared: false,
    trainingCompleted: false,
    validationCompleted: false,
    evaluationReviewed: false,
    adminApproval: false,
    modelActivated: false,
    predictionsEnabled: false,
    lastTrainingAt: null,
    modelVersion: null,
    metrics: null,
    activationRequested: activationApproved,
    reason: 'No validated institutional model is approved for activation. Rule-based threshold approval is a separate gate and is not used here.',
  };
}
