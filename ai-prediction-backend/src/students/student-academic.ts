export function isDemoCalculation(version: string | null | undefined): boolean {
  return (version ?? '').toUpperCase().includes('DEMO');
}

export function institutionalRows<T extends { calculationVersion: string }>(rows: T[] | null | undefined): T[] {
  return (rows ?? []).filter((row) => !isDemoCalculation(row.calculationVersion));
}

export interface AttendanceFacts {
  recordedSessions: number;
  presentOrLate: number | null;
  absent: number | null;
  excused: number | null;
  /** Null when no sessions exist. Zero is a real ratio of present or late sessions. */
  attendancePercent: number | null;
}

export function attendanceFacts(records: { status: string }[] | null | undefined): AttendanceFacts {
  const rows = records ?? [];
  if (rows.length === 0) {
    return { recordedSessions: 0, presentOrLate: null, absent: null, excused: null, attendancePercent: null };
  }
  const presentOrLate = rows.filter((row) => row.status === 'PRESENT' || row.status === 'LATE').length;
  const absent = rows.filter((row) => row.status === 'ABSENT').length;
  const excused = rows.filter((row) => row.status === 'EXCUSED').length;
  return {
    recordedSessions: rows.length,
    presentOrLate,
    absent,
    excused,
    attendancePercent: Math.round((presentOrLate / rows.length) * 10000) / 100,
  };
}

export interface AssessmentFacts {
  recordedScores: number;
  ungradedScores: number;
  /** Null when no numeric score is stored. Not a prediction. */
  meanPercent: number | null;
}

function asNumber(value: { toString(): string } | number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value.toString());
  return Number.isFinite(parsed) ? parsed : null;
}

export function assessmentFacts(
  scores: { score: { toString(): string } | number | string | null; assessment?: { maxScore: { toString(): string } | number | string | null } | null }[] | null | undefined,
): AssessmentFacts {
  const rows = scores ?? [];
  let recordedScores = 0;
  let ungradedScores = 0;
  let total = 0;
  for (const row of rows) {
    const score = asNumber(row.score);
    const maxScore = asNumber(row.assessment?.maxScore);
    if (score === null || maxScore === null || maxScore <= 0) {
      ungradedScores += 1;
      continue;
    }
    recordedScores += 1;
    total += (score / maxScore) * 100;
  }
  return {
    recordedScores,
    ungradedScores,
    meanPercent: recordedScores === 0 ? null : Math.round((total / recordedScores) * 100) / 100,
  };
}
