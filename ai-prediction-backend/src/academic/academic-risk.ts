import { GPA_CALCULATION_VERSION } from './grading';
import { assessmentAverage, attendanceFromStatuses, roundMetric, type AttendanceMetric } from './academic-metrics';

export const RISK_CALCULATION_VERSION = 'RULE-ACADEMIC-RISK-v1';

/**
 * No university alert policy is stored. These bands are proposed defaults for
 * admin approval. They are not official institutional policy.
 */
export const PROPOSED_RISK_THRESHOLDS = {
  approvalStatus: 'pending_admin_approval' as const,
  attendance: { criticalBelow: 60, highBelow: 75, mediumBelow: 85 },
  assessment: { criticalBelow: 40, highBelow: 50, mediumBelow: 60 },
  gpa: { criticalBelow: 2, highBelow: 2.5, mediumBelow: 3 },
};

export const ATTENDANCE_DENOMINATOR =
  'PRESENT and LATE count as attended. ABSENT remains in the denominator. EXCUSED is reported separately and is excluded. This matches the existing academic summary rule and is not a separately approved university attendance policy.';

export type RiskClass = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface RiskThresholds {
  attendance: { criticalBelow: number; highBelow: number; mediumBelow: number };
  assessment: { criticalBelow: number; highBelow: number; mediumBelow: number };
  gpa: { criticalBelow: number; highBelow: number; mediumBelow: number };
}

export interface CourseResultInput {
  courseId: string;
  courseCode: string;
  courseName: string;
  calculationVersion: string;
  status: string;
  letterGrade: string | null;
  gradePoint: number | null;
}

export interface AssessmentInput {
  courseCode: string;
  courseName: string;
  score: number | null;
  maxScore: number;
  weight: number | null;
}

export interface RiskSource {
  attendanceStatuses: string[];
  assessments: AssessmentInput[];
  gpa: number | null;
  cgpa: number | null;
  gpaCalculationVersion: string | null;
  courseResults: CourseResultInput[];
  analyzedAt: string;
  thresholds?: Partial<RiskThresholds>;
}

export interface RiskReason {
  ruleId: 'ATTENDANCE' | 'ASSESSMENT' | 'TERM_GPA' | 'CGPA' | 'FAILED_COURSE';
  classification: RiskClass;
  summary: string;
  metrics: Record<string, number | string | null>;
}

export interface CourseWeakness {
  courseCode: string;
  courseName: string;
  reason: string;
}

export interface RiskAnalysis {
  engine: 'Rule-Based Academic Risk Analysis';
  calculationVersion: typeof RISK_CALCULATION_VERSION;
  thresholdApproval: 'pending_admin_approval' | 'approved';
  attendanceDenominator: string;
  analyzedAt: string;
  classification: RiskClass | null;
  reasons: RiskReason[];
  notes: string[];
  attendance: AttendanceMetric;
  assessmentAverage: number | null;
  assessmentMethod: 'weighted' | 'arithmetic' | null;
  gpa: number | null;
  cgpa: number | null;
  courseWeaknesses: CourseWeakness[];
  completeness: {
    attendance: 'available' | 'unavailable';
    assessment: 'available' | 'unavailable';
    gpa: 'available' | 'unavailable';
    cgpa: 'available' | 'unavailable';
    courseResults: 'available' | 'unavailable';
  };
  actionable: RiskReason[];
}

const RANK: Record<RiskClass, number> = { LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };

export function isDemoVersion(version: string | null | undefined): boolean {
  return (version ?? '').toUpperCase().includes('DEMO');
}

export function institutionalCourseResults(rows: CourseResultInput[]): CourseResultInput[] {
  return rows.filter((row) => !isDemoVersion(row.calculationVersion));
}

function thresholdsOf(override?: Partial<RiskThresholds>): RiskThresholds {
  return {
    attendance: { ...PROPOSED_RISK_THRESHOLDS.attendance, ...override?.attendance },
    assessment: { ...PROPOSED_RISK_THRESHOLDS.assessment, ...override?.assessment },
    gpa: { ...PROPOSED_RISK_THRESHOLDS.gpa, ...override?.gpa },
  };
}

export function classifyMetric(value: number, bands: { criticalBelow: number; highBelow: number; mediumBelow: number }): RiskClass {
  if (value < bands.criticalBelow) return 'CRITICAL';
  if (value < bands.highBelow) return 'HIGH';
  if (value < bands.mediumBelow) return 'MEDIUM';
  return 'LOW';
}

function recordedAssessments(rows: AssessmentInput[]): Array<AssessmentInput & { percent: number; weight: number }> {
  return rows.flatMap((row) => {
    if (row.score === null || !Number.isFinite(row.score) || !Number.isFinite(row.maxScore) || row.maxScore <= 0) return [];
    return [{ ...row, percent: (row.score / row.maxScore) * 100, weight: row.weight ?? 0 }];
  });
}

export function decideRisk(source: RiskSource): RiskAnalysis {
  const thresholds = thresholdsOf(source.thresholds);
  const attendance = attendanceFromStatuses(source.attendanceStatuses);
  const recorded = recordedAssessments(source.assessments);
  const hasCompleteWeights = recorded.length > 0 && recorded.every((item) => item.weight > 0);
  const average = assessmentAverage(recorded.map((item) => ({ percent: item.percent, weight: item.weight })));
  const results = institutionalCourseResults(source.courseResults);
  const gpaUsable = source.gpaCalculationVersion === GPA_CALCULATION_VERSION && !isDemoVersion(source.gpaCalculationVersion);
  const gpa = gpaUsable && source.gpa !== null && Number.isFinite(source.gpa) ? source.gpa : null;
  const cgpa = gpaUsable && source.cgpa !== null && Number.isFinite(source.cgpa) ? source.cgpa : null;
  const reasons: RiskReason[] = [];
  const notes: string[] = [];
  const courseWeaknesses: CourseWeakness[] = [];

  if (attendance.percent !== null) {
    const classification = classifyMetric(attendance.percent, thresholds.attendance);
    reasons.push({
      ruleId: 'ATTENDANCE',
      classification,
      summary: `Attendance ${roundMetric(attendance.percent)}% (${attendance.attended} attended of ${attendance.counted} non-excused sessions; ${attendance.excused} excused excluded). Proposed ${classification} band is pending admin approval.`,
      metrics: {
        percent: roundMetric(attendance.percent),
        present: attendance.present,
        late: attendance.late,
        absent: attendance.absent,
        excused: attendance.excused,
      },
    });
  }

  if (average !== null) {
    const classification = classifyMetric(average, thresholds.assessment);
    reasons.push({
      ruleId: 'ASSESSMENT',
      classification,
      summary: `Assessment average ${roundMetric(average)}% using ${hasCompleteWeights ? 'weights' : 'an arithmetic mean of recorded scores'}. Missing scores were omitted. Proposed ${classification} band is pending admin approval.`,
      metrics: { average: roundMetric(average), recordedScores: recorded.length, method: hasCompleteWeights ? 'weighted' : 'arithmetic' },
    });
  }

  if (gpa !== null) {
    const classification = classifyMetric(gpa, thresholds.gpa);
    reasons.push({
      ruleId: 'TERM_GPA',
      classification,
      summary: `Term GPA ${gpa} from ${GPA_CALCULATION_VERSION}. Proposed ${classification} band is pending admin approval.`,
      metrics: { gpa, calculationVersion: GPA_CALCULATION_VERSION },
    });
  }

  if (cgpa !== null) {
    const classification = classifyMetric(cgpa, thresholds.gpa);
    reasons.push({
      ruleId: 'CGPA',
      classification,
      summary: `CGPA ${cgpa} from ${GPA_CALCULATION_VERSION}. Proposed ${classification} band is pending admin approval.`,
      metrics: { cgpa, calculationVersion: GPA_CALCULATION_VERSION },
    });
  }

  const failed = results.filter((row) => row.status === 'CALCULATED' && (row.letterGrade?.toUpperCase() === 'F' || row.gradePoint === 0));
  if (failed.length) {
    reasons.push({
      ruleId: 'FAILED_COURSE',
      classification: 'HIGH',
      summary: `Recorded failing result: ${failed.map((row) => row.courseCode).join(', ')}. Failure is taken only from an explicit F or grade point 0.`,
      metrics: { failedCourses: failed.length },
    });
    for (const row of failed) {
      courseWeaknesses.push({ courseCode: row.courseCode, courseName: row.courseName, reason: `Recorded failing result (${row.letterGrade ?? 'grade point 0'}).` });
    }
  }

  const byCourse = new Map<string, CourseResultInput[]>();
  for (const row of results.filter((item) => item.status === 'CALCULATED')) {
    const list = byCourse.get(row.courseId) ?? [];
    list.push(row);
    byCourse.set(row.courseId, list);
  }
  const repeated = [...byCourse.values()].filter((list) => list.length > 1);
  if (repeated.length) {
    notes.push(`Repeated course records exist for ${repeated.map((list) => list[0].courseCode).join(', ')}. No retake policy is configured, so no attempt was dropped and no risk alert was created from repetition alone.`);
  }

  const byAssessmentCourse = new Map<string, typeof recorded>();
  for (const row of recorded) {
    const list = byAssessmentCourse.get(row.courseCode) ?? [];
    list.push(row);
    byAssessmentCourse.set(row.courseCode, list);
  }
  for (const [courseCode, items] of byAssessmentCourse) {
    const courseAverage = assessmentAverage(items.map((item) => ({ percent: item.percent, weight: item.weight })));
    if (courseAverage !== null && courseAverage < thresholds.assessment.mediumBelow) {
      const name = items[0]?.courseName ?? courseCode;
      if (!courseWeaknesses.some((item) => item.courseCode === courseCode)) {
        courseWeaknesses.push({
          courseCode,
          courseName: name,
          reason: `Recorded assessment average ${roundMetric(courseAverage)}% is below the proposed medium band.`,
        });
      }
    }
  }

  const classification = reasons.length
    ? reasons.reduce<RiskClass>((worst, reason) => (RANK[reason.classification] > RANK[worst] ? reason.classification : worst), 'LOW')
    : null;

  return {
    engine: 'Rule-Based Academic Risk Analysis',
    calculationVersion: RISK_CALCULATION_VERSION,
    thresholdApproval: 'pending_admin_approval',
    attendanceDenominator: ATTENDANCE_DENOMINATOR,
    analyzedAt: source.analyzedAt,
    classification,
    reasons,
    notes,
    attendance,
    assessmentAverage: average === null ? null : roundMetric(average),
    assessmentMethod: average === null ? null : hasCompleteWeights ? 'weighted' : 'arithmetic',
    gpa,
    cgpa,
    courseWeaknesses,
    completeness: {
      attendance: attendance.percent === null ? 'unavailable' : 'available',
      assessment: average === null ? 'unavailable' : 'available',
      gpa: gpa === null ? 'unavailable' : 'available',
      cgpa: cgpa === null ? 'unavailable' : 'available',
      courseResults: results.length ? 'available' : 'unavailable',
    },
    actionable: reasons.filter((reason) => reason.classification !== 'LOW'),
  };
}

export function storedSeverity(classification: RiskClass): 'MEDIUM' | 'HIGH' {
  return classification === 'MEDIUM' ? 'MEDIUM' : 'HIGH';
}
