// Claude in Chrome recipe (worked 2026-12-08, PGPI): state of a group submission in EV, seen from a group member's account.
// Run with mcp__claude-in-chrome__javascript_tool on a tab at https://ev.us.es/learn/api/public/v1/users/me (in-page fetch fails on /ultra).
// Set COURSE and COLUMN first (column id from .../gradebook/columns; values live in the subject hub, not here).
// Limits found 2026-12-08:
// - The file names/contents of the attempt are NOT readable from a student account (v1 internal .../attempts/{id}/files → 403).
// - attemptReceipt.submissionTotalSize is NOT the sum of the uploaded file bytes (PGPI seguimiento 2: 301.584 vs 1.250.461 in the
//   Teams folder), so don't use it to check which files went in. Use status + attemptReceipt.submissionDate only.
// - `created` can be when a draft was opened (plan attempt: created 11/11, deadline 16/11); judge by submissionDate.
// - grading.attemptsAllowed 0 + scoringModel "Last": read as unlimited attempts, last one graded (not tested by resubmitting).
const COURSE = '_COURSE_ID_', COLUMN = '_COLUMN_ID_';
const B = `/learn/api/public/v2/courses/${COURSE}/gradebook/columns/${COLUMN}`;
const col = await fetch(B).then(r => r.json());
const att = await fetch(B + '/attempts?limit=50').then(r => r.json());
JSON.stringify({ name: col.name, grading: col.grading,
  attempts: (att.results || []).map(a => ({ status: a.status, created: a.created, submitted: a.attemptReceipt && a.attemptReceipt.submissionDate, group: a.groupAttemptId })) });
