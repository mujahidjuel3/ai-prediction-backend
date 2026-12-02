import { createHash } from 'node:crypto';
import { type AttendanceMetric } from './academic-metrics';
import { RISK_CALCULATION_VERSION } from './academic-risk';

export interface RiskEmailContent {
  subject: string;
  text: string;
  html: string;
}

export interface RiskEmailFacts {
  studentName: string;
  termLabel: string;
  classification: string;
  attendance: AttendanceMetric;
  assessmentAverage: number | null;
  gpa: number | null;
  cgpa: number | null;
  reasons: { ruleId: string; summary: string }[];
  weaknesses: { courseCode: string; courseName: string; reason: string }[];
}

export function resolveRiskEmailRecipient(input: {
  profileEmail: string | null;
  linkedUser: { email: string; status: string; emailOptIn: boolean | null } | null;
}): { ok: true; email: string } | { ok: false; reason: string } {
  if (!input.linkedUser) {
    return { ok: false, reason: 'This student has no linked account. Mail is only sent to the linked account email, so nothing was sent.' };
  }
  if (input.linkedUser.status !== 'ACTIVE') {
    return { ok: false, reason: 'The linked account is not active, so nothing was sent.' };
  }
  const accountEmail = input.linkedUser.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(accountEmail)) {
    return { ok: false, reason: 'The linked account email is not a valid recipient, so nothing was sent.' };
  }
  const profileEmail = input.profileEmail?.trim().toLowerCase() ?? '';
  if (profileEmail && profileEmail !== accountEmail) {
    return { ok: false, reason: 'The student profile email and the linked account email differ. Nothing was sent to either address.' };
  }
  if (!profileEmail) {
    return { ok: false, reason: 'The student profile has no email. Nothing was sent to the linked account address.' };
  }
  if (input.linkedUser.emailOptIn !== true) {
    return { ok: false, reason: 'The linked account has not opted in to email, so nothing was sent.' };
  }
  return { ok: true, email: accountEmail };
}

function metric(value: number | null, suffix = ''): string {
  return value === null ? 'No records available' : `${value}${suffix}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function composeRiskAlertEmail(facts: RiskEmailFacts): RiskEmailContent {
  const attendance = facts.attendance.percent === null
    ? 'No records available'
    : `${Math.round(facts.attendance.percent * 100) / 100}% (${facts.attendance.present} present, ${facts.attendance.late} late, ${facts.attendance.absent} absent, ${facts.attendance.excused} excused and excluded from the percentage)`;
  const lines = [
    `Dear ${facts.studentName},`,
    '',
    `Academic Sentinel has a rule-based academic risk notice for ${facts.termLabel}.`,
    `Risk category: ${facts.classification}`,
    `This notice is not a machine-learning prediction.`,
    '',
    `Attendance: ${attendance}`,
    `Assessment average: ${metric(facts.assessmentAverage, '%')}`,
    `GPA: ${metric(facts.gpa)}`,
    `CGPA: ${metric(facts.cgpa)}`,
    '',
    'Reasons:',
    ...(facts.reasons.length ? facts.reasons.map((reason) => `- ${reason.ruleId}: ${reason.summary}`) : ['- No records available']),
    '',
    'Course-specific issues:',
    ...(facts.weaknesses.length ? facts.weaknesses.map((item) => `- ${item.courseCode} ${item.courseName}: ${item.reason}`) : ['- No records available']),
    '',
    'Please contact your department office to review these stored records and agree on the next academic step.',
    '',
    `Calculation version: ${RISK_CALCULATION_VERSION}`,
    'Provider acceptance of this message does not confirm that it reached your inbox.',
  ];
  const text = lines.join('\n');
  const reasonItems = (facts.reasons.length ? facts.reasons : [{ ruleId: 'NONE', summary: 'No records available' }])
    .map((reason) => `<li>${escapeHtml(reason.ruleId)}: ${escapeHtml(reason.summary)}</li>`)
    .join('');
  const weaknessItems = (facts.weaknesses.length ? facts.weaknesses : [{ courseCode: '', courseName: '', reason: 'No records available' }])
    .map((item) => `<li>${item.courseCode ? `${escapeHtml(item.courseCode)} ${escapeHtml(item.courseName)}: ` : ''}${escapeHtml(item.reason)}</li>`)
    .join('');
  const html = `<!doctype html><html lang="en"><body style="margin:0;padding:0;background:#f8fafc;color:#0f172a;font-family:Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;padding:24px 12px;"><tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e2e8f0;border-radius:8px;">
  <tr><td style="padding:24px;font-size:16px;line-height:1.5;">
  <p style="margin:0 0 8px;font-size:13px;letter-spacing:0.04em;color:#1d4ed8;">Academic Sentinel</p>
  <h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;">Academic risk notice</h1>
  <p style="margin:0 0 12px;">Dear ${escapeHtml(facts.studentName)},</p>
  <p style="margin:0 0 12px;">This is a rule-based academic risk notice for ${escapeHtml(facts.termLabel)}. It is not a machine-learning prediction.</p>
  <p style="margin:0 0 12px;"><strong>Risk category:</strong> ${escapeHtml(facts.classification)}</p>
  <p style="margin:0 0 8px;"><strong>Attendance:</strong> ${escapeHtml(attendance)}</p>
  <p style="margin:0 0 8px;"><strong>Assessment average:</strong> ${escapeHtml(metric(facts.assessmentAverage, '%'))}</p>
  <p style="margin:0 0 8px;"><strong>GPA:</strong> ${escapeHtml(metric(facts.gpa))}</p>
  <p style="margin:0 0 12px;"><strong>CGPA:</strong> ${escapeHtml(metric(facts.cgpa))}</p>
  <p style="margin:0 0 4px;"><strong>Reasons</strong></p><ul style="margin:0 0 12px;padding-left:18px;">${reasonItems}</ul>
  <p style="margin:0 0 4px;"><strong>Course-specific issues</strong></p><ul style="margin:0 0 12px;padding-left:18px;">${weaknessItems}</ul>
  <p style="margin:0 0 12px;">Please contact your department office to review these stored records and agree on the next academic step.</p>
  <p style="margin:0;font-size:12px;line-height:1.4;color:#475569;">Calculation version ${escapeHtml(RISK_CALCULATION_VERSION)}. Provider acceptance does not confirm inbox delivery.</p>
  </td></tr></table></td></tr></table></body></html>`;
  return {
    subject: `Academic Sentinel: ${facts.classification} academic risk notice`.slice(0, 180),
    text,
    html,
  };
}

export function riskEmailFingerprint(input: { alertId: string; recipient: string; classification: string; subject: string; text: string }): string {
  return createHash('sha256').update(JSON.stringify({
    alertId: input.alertId,
    recipient: input.recipient,
    classification: input.classification,
    calculationVersion: RISK_CALCULATION_VERSION,
    subject: input.subject,
    text: input.text,
  })).digest('hex');
}
