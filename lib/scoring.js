/**
 * Smart Faculty Matching & Scoring Engine
 * Matches ARCHITECTURE.md and supabase/schema.sql.
 */

function rangesOverlap(startA, durationA, startB, durationB) {
  const endA = startA + durationA - 1;
  const endB = startB + durationB - 1;
  return startA <= endB && startB <= endA;
}

function normalizeText(value) {
  return String(value ?? "").trim().toLowerCase();
}

function hasSubjectMatch(facultySubjects, targetSubject) {
  if (!Array.isArray(facultySubjects) || !targetSubject) return false;
  const target = normalizeText(targetSubject);
  return facultySubjects.some((s) => normalizeText(s) === target);
}

/**
 * Filter out ineligible faculty and rank remaining candidates highest-score first.
 *
 * Scoring rules:
 * - Subject Match:           +50 pts
 * - Department Match:        +20 pts
 * - Credit Balance Fairness: -credit_balance * 10 pts
 * - Daily Workload Penalty:  -dailyPeriods * 5 pts
 */
export function rankEligibleFaculty({
  facultyList = [],
  timetables = [],
  acceptedSubs = [],
  leaves = [],
  unavailability = [],
  requesterId,
  date,
  dayOfWeek,
  startPeriod,
  duration = 1,
  subject = "",
  department = "",
}) {
  const targetStart = Number(startPeriod);
  const targetDuration = Math.max(1, Number(duration) || 1);
  const targetEnd = targetStart + targetDuration - 1;
  const targetDay = normalizeText(dayOfWeek);
  const targetDept = normalizeText(department);

  const ranked = [];

  for (const faculty of facultyList) {
    // 1. Strict Filtering
    if (!faculty || faculty.role !== "faculty") continue;
    if (requesterId && faculty.id === requesterId) continue;

    // Disqualify if on approved or pending leave covering `date`
    const isOnLeave = leaves.some((leave) => {
      if (leave.faculty_id !== faculty.id) return false;
      const status = normalizeText(leave.status);
      if (status !== "approved" && status !== "pending") return false;
      return leave.start_date <= date && date <= leave.end_date;
    });
    if (isOnLeave) continue;

    // Disqualify if marked unavailable on `date` during any period in range
    const isUnavailable = unavailability.some((block) => {
      if (block.faculty_id !== faculty.id) return false;
      if (block.date !== date) return false;
      const p = Number(block.period);
      return p >= targetStart && p <= targetEnd;
    });
    if (isUnavailable) continue;

    // Disqualify if teaching in timetables on `dayOfWeek` during any period in range
    const facultyDayTimetables = timetables.filter(
      (row) =>
        row.faculty_id === faculty.id &&
        normalizeText(row.day_of_week) === targetDay
    );

    const hasTimetableConflict = facultyDayTimetables.some((row) =>
      rangesOverlap(
        targetStart,
        targetDuration,
        Number(row.start_period),
        Math.max(1, Number(row.duration) || 1)
      )
    );
    if (hasTimetableConflict) continue;

    // Disqualify if already covering an accepted or pending_hod substitution on `date` during any period in range
    const facultyDateSubs = acceptedSubs.filter((sub) => {
      if (sub.substitute_id !== faculty.id) return false;
      if (sub.date !== date) return false;
      if (sub.status) {
        const st = normalizeText(sub.status);
        if (st !== "accepted" && st !== "pending_hod") return false;
      }
      return true;
    });

    const hasSubConflict = facultyDateSubs.some((sub) =>
      rangesOverlap(
        targetStart,
        targetDuration,
        Number(sub.start_period),
        Math.max(1, Number(sub.duration) || 1)
      )
    );
    if (hasSubConflict) continue;

    // 2. Weighted Scoring
    let score = 0;
    const reasons = [];

    // Subject Match (+50)
    if (hasSubjectMatch(faculty.subjects, subject)) {
      score += 50;
      reasons.push("Same subject");
    }

    // Department Match (+20)
    if (targetDept && normalizeText(faculty.department) === targetDept) {
      score += 20;
      reasons.push(`Same dept (${faculty.department})`);
    }

    // Credit Balance Fairness (-credit_balance * 10)
    const creditBalance = Number(faculty.credit_balance ?? 0);
    score += -creditBalance * 10;
    if (creditBalance < 0) {
      const absVal = Math.abs(creditBalance);
      reasons.push(
        `Owes swap (${creditBalance} credit${absVal === 1 ? "" : "s"})`
      );
    } else if (creditBalance === 0) {
      reasons.push("Balanced credits (0)");
    } else {
      reasons.push(`High credit (+${creditBalance})`);
    }

    // Daily Workload Penalty (-dailyPeriods * 5)
    const timetablePeriods = facultyDayTimetables.reduce(
      (sum, row) => sum + Math.max(1, Number(row.duration) || 1),
      0
    );
    const coveringPeriods = facultyDateSubs.reduce(
      (sum, sub) => sum + Math.max(1, Number(sub.duration) || 1),
      0
    );
    const dailyPeriods = timetablePeriods + coveringPeriods;
    score += -dailyPeriods * 5;

    if (dailyPeriods === 0) {
      reasons.push("Free day (0 classes)");
    } else if (dailyPeriods <= 2) {
      reasons.push(
        `Light day (${dailyPeriods} class${dailyPeriods === 1 ? "" : "es"})`
      );
    } else {
      reasons.push(`Busy day (${dailyPeriods} periods)`);
    }

    ranked.push({
      id: faculty.id,
      name: faculty.name,
      email: faculty.email,
      department: faculty.department,
      subjects: faculty.subjects || [],
      credit_balance: creditBalance,
      score,
      reasons,
      dailyPeriods,
    });
  }

  // Sort highest score first; deterministic tie-breakers
  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.credit_balance !== b.credit_balance) {
      return a.credit_balance - b.credit_balance;
    }
    if (a.dailyPeriods !== b.dailyPeriods) {
      return a.dailyPeriods - b.dailyPeriods;
    }
    return String(a.name).localeCompare(String(b.name));
  });

  return ranked;
}
