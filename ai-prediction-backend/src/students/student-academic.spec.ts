import { assessmentFacts, attendanceFacts, institutionalRows } from './student-academic';

describe('student academic facts', () => {
  it('keeps stored GPA and hides demo calculation versions', () => {
    const rows = institutionalRows([
      { id: 'real', calculationVersion: 'NU-GPA-v1', gpa: '3.50', cgpa: '3.42' },
      { id: 'demo', calculationVersion: 'DEMO-IST-CSE-v2', gpa: '4.00', cgpa: '4.00' },
    ]);
    expect(rows.map((row) => row.id)).toEqual(['real']);
  });

  it('does not turn missing attendance or scores into zero', () => {
    expect(attendanceFacts([])).toEqual({
      recordedSessions: 0,
      presentOrLate: null,
      absent: null,
      excused: null,
      attendancePercent: null,
    });
    expect(assessmentFacts([{ score: null, assessment: { maxScore: '100' } }])).toEqual({
      recordedScores: 0,
      ungradedScores: 1,
      meanPercent: null,
    });
  });

  it('uses recorded attendance and assessment values', () => {
    expect(attendanceFacts([{ status: 'PRESENT' }, { status: 'ABSENT' }, { status: 'LATE' }, { status: 'EXCUSED' }])).toEqual({
      recordedSessions: 4,
      presentOrLate: 2,
      absent: 1,
      excused: 1,
      attendancePercent: 50,
    });
    expect(attendanceFacts([{ status: 'ABSENT' }, { status: 'ABSENT' }]).attendancePercent).toBe(0);
    expect(assessmentFacts([
      { score: '40', assessment: { maxScore: '50' } },
      { score: '30', assessment: { maxScore: '50' } },
    ]).meanPercent).toBe(70);
  });
});
