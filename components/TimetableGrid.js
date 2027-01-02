"use client";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
const PERIODS = [1, 2, 3, 4, 5, 6];

function getWeekdayNameFromDate(dateStr) {
  if (!dateStr) return null;
  const parts = String(dateStr).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  return date.toLocaleDateString("en-US", { weekday: "long" });
}

/**
 * Reusable Monday–Friday × Periods 1–6 timetable grid.
 *
 * Props:
 * - entries: array of timetable rows { id, faculty_id, faculty_name?, day_of_week, start_period, duration, block_id, subject, section, room }
 * - substitutions: optional array of accepted substitution_requests for the visible week
 *     { id, timetable_id, date, start_period, duration, substitute_id, substitute_name?, handover_note? }
 * - viewMode: "student" (shows faculty name) | "faculty" (shows section name)
 * - onSelectPeriod: optional callback receiving the rendered slot object (makes cells interactive when provided)
 * - weekDates: optional map of { Monday: "YYYY-MM-DD", ... } shown subtly beside each day
 * - emptyMessage: optional custom message when a cell has no class
 */
export default function TimetableGrid({
  entries = [],
  substitutions = [],
  viewMode = "student",
  onSelectPeriod,
  weekDates = null,
}) {
  const isInteractive = typeof onSelectPeriod === "function";

  // Build lookup: timetable_id -> array of accepted substitutions
  const subsByTimetable = new Map();
  for (const sub of substitutions) {
    if (!sub || !sub.timetable_id) continue;
    if (!subsByTimetable.has(sub.timetable_id)) {
      subsByTimetable.set(sub.timetable_id, []);
    }
    subsByTimetable.get(sub.timetable_id).push(sub);
  }

  function findSubstitutionForPeriod(entry, period) {
    const candidates = subsByTimetable.get(entry.id) || [];
    for (const sub of candidates) {
      const subDay = sub.day_of_week || getWeekdayNameFromDate(sub.date);
      if (subDay && subDay !== entry.day_of_week) continue;
      const subStart = Number(sub.start_period ?? entry.start_period);
      const subDur = Number(sub.duration ?? entry.duration ?? 1);
      if (period >= subStart && period < subStart + subDur) {
        return sub;
      }
    }
    return null;
  }

  // Group entries by day, then expand into rendered cells (merging multi-period labs)
  function getDayCells(day) {
    const dayEntries = entries.filter((e) => e.day_of_week === day);
    const entryByPeriod = new Map();

    for (const entry of dayEntries) {
      const start = Number(entry.start_period);
      const dur = Math.max(1, Number(entry.duration) || 1);
      for (let p = start; p < start + dur && p <= 6; p++) {
        entryByPeriod.set(p, entry);
      }
    }

    const cells = [];
    let p = 1;
    while (p <= 6) {
      const entry = entryByPeriod.get(p);
      if (!entry) {
        cells.push({ type: "empty", key: `${day}-empty-${p}`, period: p, colSpan: 1 });
        p += 1;
        continue;
      }

      const entryStart = Number(entry.start_period);
      const entryDur = Math.max(1, Number(entry.duration) || 1);
      const entryEnd = Math.min(6, entryStart + entryDur - 1);
      const activeSub = findSubstitutionForPeriod(entry, p);

      // Merge contiguous periods belonging to the same entry AND same substitution state
      // (keeps full 3-hour labs merged into 1 card, and cleanly splits only if partially substituted)
      let span = 1;
      while (p + span <= entryEnd) {
        const nextSub = findSubstitutionForPeriod(entry, p + span);
        const sameSub = (activeSub?.id || null) === (nextSub?.id || null);
        if (!sameSub) break;
        span += 1;
      }

      const isLab = entryDur > 1 || Boolean(entry.block_id);

      cells.push({
        type: "class",
        key: `${day}-${entry.id}-${p}`,
        period: p,
        colSpan: span,
        entry,
        isLab,
        isFullBlock: span === entryDur,
        substitution: activeSub,
      });

      p += span;
    }

    return cells;
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[780px] border-collapse table-fixed">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50">
              <th className="w-32 px-4 py-3 text-left text-xs font-semibold tracking-wider text-slate-500 uppercase">
                Day
              </th>
              {PERIODS.map((period) => (
                <th
                  key={period}
                  className="border-l border-slate-200 px-3 py-3 text-center text-xs font-semibold tracking-wider text-slate-600 uppercase"
                >
                  <div>P{period}</div>
                  <div className="mt-0.5 text-[10px] font-medium tracking-normal text-slate-400 normal-case">
                    Period {period}
                  </div>
                </th>
              ))}
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-200">
            {DAYS.map((day) => {
              const cells = getDayCells(day);
              const dateLabel = weekDates?.[day];

              return (
                <tr key={day} className="align-stretch">
                  <th
                    scope="row"
                    className="bg-slate-50/70 px-4 py-3 text-left align-middle"
                  >
                    <div className="text-sm font-semibold text-slate-900">
                      {day}
                    </div>
                    {dateLabel && (
                      <div className="mt-0.5 text-xs font-normal text-slate-500">
                        {dateLabel}
                      </div>
                    )}
                  </th>

                  {cells.map((cell) => {
                    if (cell.type === "empty") {
                      return (
                        <td
                          key={cell.key}
                          className="border-l border-slate-100 bg-white p-2 text-center align-middle"
                        >
                          <span className="text-xs text-slate-300">Free</span>
                        </td>
                      );
                    }

                    const { entry, isLab, isFullBlock, substitution, colSpan } =
                      cell;
                    const isCovering = Boolean(entry.is_covering);
                    const isSubstituted = Boolean(substitution) && !isCovering;
                    const isSwap = isSubstituted && substitution?.mode === "swap";
                    const swapSubject = substitution?.swap_subject || null;
                    const displayedSubject =
                      isSwap && swapSubject ? swapSubject : entry.subject;
                    const originalFaculty =
                      entry.faculty_name || "Assigned Faculty";
                    const substituteFaculty =
                      substitution?.substitute_name || "Substitute Faculty";
                    const primarySubtitle =
                      viewMode === "student"
                        ? isSubstituted
                          ? substituteFaculty
                          : originalFaculty
                        : entry.section;

                    const cellStyles = isCovering
                      ? "border-emerald-300 bg-emerald-50/90 hover:border-emerald-400"
                      : isSwap
                        ? "border-purple-300 bg-purple-50/90 hover:border-purple-400"
                        : isSubstituted
                          ? "border-amber-300 bg-amber-50/90 hover:border-amber-400"
                          : isLab
                            ? "border-indigo-200 bg-indigo-50/80 hover:border-indigo-300"
                            : "border-slate-200 bg-slate-50/80 hover:border-slate-300";

                    const slotPayload = {
                      ...entry,
                      rendered_start_period: cell.period,
                      rendered_duration: colSpan,
                      date: weekDates?.[day] || null,
                      substitution: substitution || entry.substitution || null,
                    };

                    const cardContent = (
                      <>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isCovering && (
                            <span className="inline-flex items-center rounded-full bg-emerald-200/80 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-emerald-900 uppercase">
                              Covering
                            </span>
                          )}
                          {isSubstituted && (
                            <span
                              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase ${
                                isSwap
                                  ? "bg-purple-200/80 text-purple-900"
                                  : "bg-amber-200/80 text-amber-900"
                              }`}
                            >
                              {isSwap ? "Swapped" : "Substituted"}
                            </span>
                          )}
                          {isLab && (
                            <span className="inline-flex items-center rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-800">
                              Lab &bull;{" "}
                              {isFullBlock
                                ? `${entry.duration} hrs`
                                : `${colSpan}/${entry.duration} hr`}
                            </span>
                          )}
                        </div>

                        <div className="mt-1.5 text-sm font-semibold leading-snug text-slate-900">
                          {viewMode === "student" ? displayedSubject : entry.subject}
                        </div>

                        <div
                          className={`mt-1 text-xs font-medium ${
                            isSwap && viewMode === "student"
                              ? "text-purple-900"
                              : isSubstituted && viewMode === "student"
                                ? "text-amber-900"
                                : "text-slate-600"
                          }`}
                        >
                          {primarySubtitle}
                        </div>

                        {isCovering && viewMode === "faculty" && (
                          <div className="mt-0.5 text-[11px] text-emerald-800">
                            For: {entry.covering_for || originalFaculty}
                          </div>
                        )}

                        {isSubstituted && viewMode === "student" && (
                          <div
                            className={`mt-0.5 text-[11px] ${
                              isSwap ? "text-purple-700" : "text-amber-700"
                            }`}
                          >
                            {isSwap
                              ? `Swapped from ${entry.subject} (${originalFaculty})`
                              : `Covering for ${originalFaculty}`}
                          </div>
                        )}

                        {isSubstituted && viewMode === "faculty" && (
                          <div
                            className={`mt-0.5 text-[11px] ${
                              isSwap ? "text-purple-800" : "text-amber-800"
                            }`}
                          >
                            {isSwap
                              ? `Swap: ${swapSubject || "Class"} (${substituteFaculty})`
                              : `Sub: ${substituteFaculty}`}
                          </div>
                        )}

                        <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500">
                          <span className="rounded bg-white/80 px-1.5 py-0.5 font-medium text-slate-600 ring-1 ring-slate-200/80">
                            {entry.room || "TBD"}
                          </span>
                          {colSpan > 1 && (
                            <span className="font-medium text-slate-500">
                              P{cell.period}&ndash;P{cell.period + colSpan - 1}
                            </span>
                          )}
                        </div>
                      </>
                    );

                    return (
                      <td
                        key={cell.key}
                        colSpan={colSpan}
                        className="border-l border-slate-100 p-2 align-top"
                      >
                        {isInteractive ? (
                          <button
                            type="button"
                            onClick={() => onSelectPeriod(slotPayload)}
                            className={`flex h-full min-h-[104px] w-full flex-col justify-between rounded-xl border p-2.5 text-left transition focus:ring-2 focus:ring-indigo-300 focus:outline-none cursor-pointer ${cellStyles}`}
                          >
                            {cardContent}
                          </button>
                        ) : (
                          <div
                            className={`flex h-full min-h-[104px] flex-col justify-between rounded-xl border p-2.5 transition ${cellStyles}`}
                          >
                            {cardContent}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
