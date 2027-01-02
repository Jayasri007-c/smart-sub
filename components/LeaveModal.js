"use client";

import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import {
  checkTwoHourCutoff,
  computeDynamicExpiry,
  formatPeriodRange,
  formatPeriodTime,
  formatShortDate,
  toLocalISODate,
} from "@/lib/periodTimes";

function parseLocalDate(dateStr) {
  if (!dateStr) return null;
  const parts = String(dateStr).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function getInclusiveDayCount(startStr, endStr) {
  const s = parseLocalDate(startStr);
  const e = parseLocalDate(endStr);
  if (!s || !e || e < s) return 0;
  return Math.round((e.getTime() - s.getTime()) / (24 * 60 * 60 * 1000)) + 1;
}

function buildAffectedClasses(timetables, startStr, endStr) {
  const s = parseLocalDate(startStr);
  const e = parseLocalDate(endStr);
  if (!s || !e || e < s) return [];

  const items = [];
  const cursor = new Date(s);

  while (cursor <= e) {
    const iso = toLocalISODate(cursor);
    const dayName = cursor.toLocaleDateString("en-US", { weekday: "long" });
    const dayRows = timetables
      .filter((t) => t.day_of_week === dayName)
      .sort((a, b) => Number(a.start_period) - Number(b.start_period));

    for (const row of dayRows) {
      const cutoff = checkTwoHourCutoff(iso, row.start_period);
      items.push({
        key: `${iso}-${row.id}`,
        date: iso,
        dayOfWeek: dayName,
        timetableId: row.id,
        startPeriod: Number(row.start_period),
        duration: Math.max(1, Number(row.duration) || 1),
        blockId: row.block_id || null,
        subject: row.subject,
        section: row.section,
        room: row.room,
        isEmergencyCutoff: cutoff.isEmergency,
        minutesUntilStart: cutoff.minutesUntilStart,
      });
    }

    cursor.setDate(cursor.getDate() + 1);
  }

  return items;
}

export default function LeaveModal({ facultyId, onClose, onSuccess }) {
  const [todayIso, setTodayIso] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => {
      const now = new Date();
      const today = toLocalISODate(now);
      const tomorrow = new Date(now);
      tomorrow.setDate(tomorrow.getDate() + 1);
      const tomorrowIso = toLocalISODate(tomorrow);
      setTodayIso(today);
      setStartDate((prev) => prev || tomorrowIso);
      setEndDate((prev) => prev || tomorrowIso);
    }, 0);
    return () => clearTimeout(timer);
  }, []);
  const [reason, setReason] = useState("");

  // Loaded faculty timetables & colleagues for direct match dropdown
  const [dataState, setDataState] = useState({
    loading: true,
    timetables: [],
    colleagues: [],
    error: "",
  });

  // Per-class overrides keyed by `${date}-${timetableId}`
  // { mode: "broadcast" | "direct" | "escalate", substituteId: "", handoverNote: "" }
  const [overrides, setOverrides] = useState({});

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  // Close on Escape
  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // Fetch this faculty's weekly timetable and colleague list
  useEffect(() => {
    let active = true;

    async function loadBaseData() {
      try {
        const [ttRes, colRes] = await Promise.all([
          supabase
            .from("timetables")
            .select(
              "id, day_of_week, start_period, duration, block_id, subject, section, room"
            )
            .eq("faculty_id", facultyId)
            .order("start_period", { ascending: true }),
          supabase
            .from("users")
            .select("id, name, department, credit_balance")
            .eq("role", "faculty")
            .neq("id", facultyId)
            .order("name", { ascending: true }),
        ]);

        if (!active) return;
        if (ttRes.error || colRes.error) {
          setDataState({
            loading: false,
            timetables: [],
            colleagues: [],
            error: ttRes.error?.message || colRes.error?.message || "",
          });
          return;
        }

        setDataState({
          loading: false,
          timetables: ttRes.data || [],
          colleagues: colRes.data || [],
          error: "",
        });
      } catch {
        if (!active) return;
        setDataState({
          loading: false,
          timetables: [],
          colleagues: [],
          error: "Unable to load timetable data from Supabase.",
        });
      }
    }

    loadBaseData();
    return () => {
      active = false;
    };
  }, [facultyId]);

  const invalidRange = Boolean(startDate && endDate && endDate < startDate);
  const dayCount = useMemo(
    () => getInclusiveDayCount(startDate, endDate),
    [startDate, endDate]
  );
  const isExtendedLeave = dayCount > 7;

  const affectedClasses = useMemo(() => {
    if (invalidRange || isExtendedLeave || dataState.loading) return [];
    return buildAffectedClasses(dataState.timetables, startDate, endDate);
  }, [
    invalidRange,
    isExtendedLeave,
    dataState.loading,
    dataState.timetables,
    startDate,
    endDate,
  ]);

  function getRowConfig(item) {
    const existing = overrides[item.key];
    const defaultMode = item.isEmergencyCutoff ? "escalate" : "broadcast";
    return {
      mode: item.isEmergencyCutoff
        ? "escalate"
        : existing?.mode || defaultMode,
      substituteId:
        existing?.substituteId || dataState.colleagues[0]?.id || "",
      handoverNote: existing?.handoverNote || "",
    };
  }

  function updateRowConfig(key, patch) {
    setOverrides((prev) => ({
      ...prev,
      [key]: {
        ...(prev[key] || {}),
        ...patch,
      },
    }));
  }

  function handleBroadcastAll() {
    setOverrides((prev) => {
      const next = { ...prev };
      for (const item of affectedClasses) {
        if (item.isEmergencyCutoff) continue;
        next[item.key] = {
          ...(next[item.key] || {}),
          mode: "broadcast",
          substituteId: "",
        };
      }
      return next;
    });
  }

  async function handleSubmitExtendedLeave() {
    setSubmitting(true);
    setSubmitError("");

    try {
      const { error } = await supabase.from("leaves").insert({
        faculty_id: facultyId,
        start_date: startDate,
        end_date: endDate,
        reason: reason.trim() || null,
        status: "escalated",
      });

      if (error) {
        setSubmitError(error.message);
        return;
      }

      onSuccess(
        `Extended leave (${dayCount} days) submitted directly to HOD for timetable override.`
      );
    } catch {
      setSubmitError("Failed to submit extended leave.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitShortLeave(event) {
    event.preventDefault();
    if (invalidRange) {
      setSubmitError("End Date must be on or after Start Date.");
      return;
    }

    if (isExtendedLeave) {
      await handleSubmitExtendedLeave();
      return;
    }

    // Validate any direct-match rows have a colleague selected
    for (const item of affectedClasses) {
      const cfg = getRowConfig(item);
      if (cfg.mode === "direct" && !cfg.substituteId) {
        setSubmitError(
          `Select a colleague for ${item.subject} on ${formatShortDate(item.date)} (${formatPeriodRange(item.startPeriod, item.duration)}).`
        );
        return;
      }
    }

    setSubmitting(true);
    setSubmitError("");

    try {
      // 1. Insert 1 row into leaves
      const { data: leaveRow, error: leaveError } = await supabase
        .from("leaves")
        .insert({
          faculty_id: facultyId,
          start_date: startDate,
          end_date: endDate,
          reason: reason.trim() || null,
          status: "pending",
        })
        .select("id")
        .single();

      if (leaveError || !leaveRow?.id) {
        setSubmitError(leaveError?.message || "Failed to create leave record.");
        return;
      }

      // 2. Insert 1 substitution_requests row per affected class/block linked to leave_id
      if (affectedClasses.length > 0) {
        const requestsPayload = affectedClasses.map((item) => {
          const cfg = getRowConfig(item);
          const isEscalate = cfg.mode === "escalate";
          const isDirect = cfg.mode === "direct";

          return {
            leave_id: leaveRow.id,
            timetable_id: item.timetableId,
            requester_id: facultyId,
            substitute_id: isDirect ? cfg.substituteId : null,
            date: item.date,
            start_period: item.startPeriod,
            duration: item.duration,
            mode: isEscalate ? "direct" : cfg.mode,
            swap_timetable_id: null,
            status: isEscalate ? "escalated" : "pending",
            handover_note: cfg.handoverNote.trim() || null,
            expires_at: isDirect
              ? computeDynamicExpiry(item.date, item.startPeriod)
              : null,
          };
        });

        const { error: reqError } = await supabase
          .from("substitution_requests")
          .insert(requestsPayload);

        if (reqError) {
          setSubmitError(
            `Leave saved, but failed to create class requests: ${reqError.message}`
          );
          return;
        }
      }

      const count = affectedClasses.length;
      onSuccess(
        count === 0
          ? "Leave submitted — no class requests needed for this date range."
          : `Leave submitted — ${count} class request${
              count === 1 ? "" : "s"
            } created.`
      );
    } catch {
      setSubmitError("Failed to submit leave request. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="leave-modal-title"
    >
      <form
        onSubmit={handleSubmitShortLeave}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 bg-slate-50/80 px-6 py-4">
          <div>
            <h2
              id="leave-modal-title"
              className="text-lg font-bold text-slate-900"
            >
              Apply for Leave
            </h2>
            <p className="mt-0.5 text-sm text-slate-600">
              Preview affected classes and broadcast or assign coverage in one
              step.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-200/70 hover:text-slate-700 cursor-pointer"
          >
            <svg
              className="h-5 w-5"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth="2"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* Date Range & Reason Inputs */}
          <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="leave-start-date"
                className="block text-xs font-semibold tracking-wider text-slate-600 uppercase"
              >
                Start Date
              </label>
              <input
                id="leave-start-date"
                type="date"
                required
                min={todayIso}
                value={startDate}
                onChange={(e) => {
                  const nextStart = e.target.value;
                  setStartDate(nextStart);
                  if (endDate && nextStart > endDate) {
                    setEndDate(nextStart);
                  }
                  setSubmitError("");
                }}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
              />
            </div>

            <div>
              <label
                htmlFor="leave-end-date"
                className="block text-xs font-semibold tracking-wider text-slate-600 uppercase"
              >
                End Date
              </label>
              <input
                id="leave-end-date"
                type="date"
                required
                min={startDate || todayIso}
                value={endDate}
                onChange={(e) => {
                  setEndDate(e.target.value);
                  setSubmitError("");
                }}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="leave-reason"
                className="block text-xs font-semibold tracking-wider text-slate-600 uppercase"
              >
                Reason{" "}
                <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <input
                id="leave-reason"
                type="text"
                maxLength={200}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g., Medical appointment, conference, personal work"
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
              />
            </div>
          </div>

          {invalidRange && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              End Date must be on or after Start Date.
            </div>
          )}

          {dataState.error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {dataState.error}
            </div>
          )}

          {/* Extended Leave (> 7 days) */}
          {!invalidRange && isExtendedLeave && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-950">
              <p className="font-semibold">
                Extended leave detected (&gt; 7 days) &mdash; {dayCount} days
                selected
              </p>
              <p className="mt-1 text-indigo-900">
                Extended leave detected (&gt; 7 days). This will skip individual
                period broadcasting and route directly to the HOD for a
                date-range timetable override.
              </p>
            </div>
          )}

          {/* Short Leave (1–7 days) Auto-Preview */}
          {!invalidRange && !isExtendedLeave && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold tracking-wider text-slate-600 uppercase">
                    Affected Classes ({dayCount} day{dayCount === 1 ? "" : "s"})
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {affectedClasses.length} class
                    {affectedClasses.length === 1 ? "" : "es"} found in your
                    weekly timetable.
                  </p>
                </div>

                {affectedClasses.length > 0 && (
                  <button
                    type="button"
                    onClick={handleBroadcastAll}
                    className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 cursor-pointer"
                  >
                    Broadcast All Periods
                  </button>
                )}
              </div>

              {dataState.loading ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-8 text-center text-sm text-slate-500">
                  Scanning your timetable for affected classes...
                </div>
              ) : affectedClasses.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-sm text-slate-500">
                  No scheduled classes fall between{" "}
                  <strong className="text-slate-700">
                    {formatShortDate(startDate)}
                  </strong>{" "}
                  and{" "}
                  <strong className="text-slate-700">
                    {formatShortDate(endDate)}
                  </strong>
                  . You can still submit this leave record.
                </div>
              ) : (
                <div className="space-y-3">
                  {affectedClasses.map((item) => {
                    const cfg = getRowConfig(item);
                    const isLab = item.duration > 1 || Boolean(item.blockId);

                    return (
                      <div
                        key={item.key}
                        className={`rounded-xl border p-4 ${
                          item.isEmergencyCutoff
                            ? "border-amber-300 bg-amber-50/60"
                            : "border-slate-200 bg-white"
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-slate-900">
                                {item.subject}
                              </span>
                              {isLab && (
                                <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-800">
                                  Lab &bull; {item.duration} hrs
                                </span>
                              )}
                              {item.isEmergencyCutoff && (
                                <span className="rounded-full bg-amber-200/80 px-2 py-0.5 text-[10px] font-semibold text-amber-900 uppercase">
                                  &lt; 2h Cutoff &rarr; HOD
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                              <span>
                                <strong>{item.dayOfWeek}</strong>,{" "}
                                {formatShortDate(item.date)}
                              </span>
                              <span>
                                {formatPeriodRange(
                                  item.startPeriod,
                                  item.duration
                                )}{" "}
                                ({formatPeriodTime(item.startPeriod)})
                              </span>
                              <span>{item.section}</span>
                              <span>{item.room || "TBD"}</span>
                            </div>
                          </div>
                        </div>

                        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                          <div className="sm:col-span-4">
                            <label className="block text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
                              Coverage Mode
                            </label>
                            <select
                              disabled={item.isEmergencyCutoff}
                              value={cfg.mode}
                              onChange={(e) =>
                                updateRowConfig(item.key, {
                                  mode: e.target.value,
                                })
                              }
                              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 disabled:bg-amber-50 disabled:text-amber-900"
                            >
                              <option value="broadcast">Open Broadcast</option>
                              <option value="direct">Direct Match</option>
                              <option value="escalate">Escalate to HOD</option>
                            </select>
                          </div>

                          {cfg.mode === "direct" && !item.isEmergencyCutoff && (
                            <div className="sm:col-span-4">
                              <label className="block text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
                                Assign Colleague
                              </label>
                              <select
                                value={cfg.substituteId}
                                onChange={(e) =>
                                  updateRowConfig(item.key, {
                                    substituteId: e.target.value,
                                  })
                                }
                                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
                              >
                                {dataState.colleagues.length === 0 ? (
                                  <option value="">No colleagues found</option>
                                ) : (
                                  dataState.colleagues.map((col) => (
                                    <option key={col.id} value={col.id}>
                                      {col.name} ({col.department || "Dept"}
                                      {typeof col.credit_balance === "number"
                                        ? ` • ${
                                            col.credit_balance > 0
                                              ? `+${col.credit_balance}`
                                              : col.credit_balance
                                          }`
                                        : ""}
                                      )
                                    </option>
                                  ))
                                )}
                              </select>
                            </div>
                          )}

                          <div
                            className={
                              cfg.mode === "direct" && !item.isEmergencyCutoff
                                ? "sm:col-span-4"
                                : "sm:col-span-8"
                            }
                          >
                            <label className="block text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
                              Handover Note{" "}
                              <span className="font-normal text-slate-400">
                                (optional)
                              </span>
                            </label>
                            <input
                              type="text"
                              maxLength={200}
                              value={cfg.handoverNote}
                              onChange={(e) =>
                                updateRowConfig(item.key, {
                                  handoverNote: e.target.value,
                                })
                              }
                              placeholder="Topic / slides / lab instructions"
                              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {submitError && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
            >
              {submitError}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-200 bg-slate-50/80 px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 cursor-pointer"
          >
            Cancel
          </button>

          <button
            type="submit"
            disabled={submitting || invalidRange || dataState.loading}
            className={`rounded-lg px-4 py-2 text-sm font-semibold text-white shadow-sm transition disabled:opacity-60 cursor-pointer ${
              isExtendedLeave
                ? "bg-amber-600 hover:bg-amber-700"
                : "bg-indigo-600 hover:bg-indigo-700"
            }`}
          >
            {submitting
              ? "Submitting..."
              : isExtendedLeave
                ? "Submit Extended Leave to HOD"
                : affectedClasses.length > 0
                  ? `Submit Leave & ${affectedClasses.length} Request${
                      affectedClasses.length === 1 ? "" : "s"
                    }`
                  : "Submit Leave"}
          </button>
        </div>
      </form>
    </div>
  );
}
