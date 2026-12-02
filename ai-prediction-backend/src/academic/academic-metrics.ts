/**
 * Attendance denominator used by AcademicSummaryService:
 * PRESENT and LATE count as attended. ABSENT stays in the denominator.
 * EXCUSED is counted separately and is excluded from the denominator.
 * No non-excused session means the percentage is unavailable, not zero.
 */
export interface AttendanceMetric {
  present: number;
  late: number;
  absent: number;
  excused: number;
  counted: number;
  attended: number;
  percent: number | null;
}

export function attendanceFromStatuses(statuses: string[]): AttendanceMetric {
  let present = 0;
  let late = 0;
  let absent = 0;
  let excused = 0;
  for (const status of statuses) {
    if (status === 'PRESENT') present += 1;
    else if (status === 'LATE') late += 1;
    else if (status === 'ABSENT') absent += 1;
    else if (status === 'EXCUSED') excused += 1;
  }
  const counted = present + late + absent;
  const attended = present + late;
  return {
    present,
    late,
    absent,
    excused,
    counted,
    attended,
    percent: counted > 0 ? (attended / counted) * 100 : null,
  };
}

export interface ScoredAssessment {
  percent: number;
  weight: number;
}

/**
 * Weighted percentage when every recorded score has a positive weight.
 * Otherwise the arithmetic mean of recorded percentages.
 * An empty list is unavailable, not zero. Null scores are omitted by the caller.
 */
export function assessmentAverage(items: ScoredAssessment[]): number | null {
  if (!items.length) return null;
  const hasCompleteWeights = items.every((item) => item.weight > 0);
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
  if (hasCompleteWeights && totalWeight > 0) {
    return items.reduce((sum, item) => sum + item.percent * item.weight, 0) / totalWeight;
  }
  return items.reduce((sum, item) => sum + item.percent, 0) / items.length;
}

export function roundMetric(value: number): number {
  return Math.round(value * 100) / 100;
}
