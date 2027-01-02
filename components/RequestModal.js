"use client";

import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { getAuthHeaders } from "@/lib/auth";
import {
  checkTwoHourCutoff,
  computeDynamicExpiry,
  formatPeriodRange,
  formatPeriodTime,
  formatShortDate,
  toLocalISODate,
} from "@/lib/periodTimes";

const MODES = [
  { key: "direct", label: "Direct Match" },
  { key: "swap", label: "Mutual Swap" },
  { key: "broadcast", label: "Open Broadcast Pool" },
];

function buildNextSevenDaysMap() {
  const map = new Map();
  const base = new Date();
  for (let i = 0; i < 7; i++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
    const dayName = d.toLocaleDateString("en-US", { weekday: "long" });
    if (!map.has(dayName)) map.set(dayName, []);
    map.get(dayName).push({
      iso: toLocalISODate(d),
      label: d.toLocaleDateString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
      }),
    });
  }
  return map;
}

function formatExpiryPreview(isoString) {
  if (!isoString) return "";
  const d = new Date(isoString);
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function creditBadgeClass(balance) {
  const val = Number(balance ?? 0);
  if (val > 0) return "bg-emerald-50 text-emerald-800 border-emerald-200";
  if (val < 0) return "bg-rose-50 text-rose-800 border-rose-200";
  return "bg-slate-100 text-slate-700 border-slate-200";
}

export default function RequestModal({ slot, requesterId, onClose, onSuccess }) {
  const timetableId = slot.id;
  const dateStr = slot.date;
  const startPeriod = Number(slot.start_period);
  const duration = Math.max(1, Number(slot.duration) || 1);
  const isLab = duration > 1 || Boolean(slot.block_id);

  // Evaluate 2-hour cutoff at modal open time
  const [cutoffInfo] = useState(() => checkTwoHourCutoff(dateStr, startPeriod));
  const { isEmergency, minutesUntilStart } = cutoffInfo;

  // Dynamic timeout preview for direct/swap requests
  const expiryIsoPreview = useMemo(
    () => computeDynamicExpiry(dateStr, startPeriod),
    [dateStr, startPeriod]
  );

  // Match loading state (always fetch ranked faculty, including for emergency dual routing)
  const [matchState, setMatchState] = useState({
    loading: true,
    matches: [],
    zeroMatches: false,
    error: "",
  });

  // Request mode & form state
  const [mode, setMode] = useState("direct");
  const [selectedFacultyId, setSelectedFacultyId] = useState("");
  const [handoverNote, setHandoverNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  // Mutual Swap colleague timetable slots for the next 7 days
  const [swapState, setSwapState] = useState({
    loading: false,
    facultyId: "",
    slots: [],
    error: "",
  });
  const [selectedSwapId, setSelectedSwapId] = useState("");

  // Lab Split state (when duration > 1 and zeroMatches === true)
  const [splitMode, setSplitMode] = useState(false);
  const [splitLoading, setSplitLoading] = useState(false);
  const [splitSlots, setSplitSlots] = useState([]);
  const [splitError, setSplitError] = useState("");

  // Close on Escape key
  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // Auto-fetch live ranked matches when modal opens (including < 2h emergencies)
  useEffect(() => {
    let active = true;

    async function fetchMatches() {
      try {
        const params = new URLSearchParams({
          timetable_id: timetableId,
          date: dateStr,
          start_period: String(startPeriod),
          duration: String(duration),
        });
        const headers = await getAuthHeaders();
        const res = await fetch(`/api/match?${params.toString()}`, { headers });
        const data = await res.json();

        if (!active) return;
        if (!res.ok || !data.ok) {
          setMatchState({
            loading: false,
            matches: [],
            zeroMatches: false,
            error: data.error || "Failed to load eligible faculty matches.",
          });
          return;
        }

        const list = data.matches || [];
        setMatchState({
          loading: false,
          matches: list,
          zeroMatches: Boolean(data.zeroMatches),
          error: "",
        });
        if (list.length > 0) {
          setSelectedFacultyId(list[0].id);
        }
      } catch {
        if (!active) return;
        setMatchState({
          loading: false,
          matches: [],
          zeroMatches: false,
          error: "Network error while fetching ranked matches.",
        });
      }
    }

    fetchMatches();

    return () => {
      active = false;
    };
  }, [timetableId, dateStr, startPeriod, duration]);

  // Load selected colleague's upcoming classes (next 7 days) when Mutual Swap tab is active
  useEffect(() => {
    if (mode !== "swap" || !selectedFacultyId) return;

    let active = true;
    const dayMap = buildNextSevenDaysMap();

    async function loadColleagueClasses() {
      setSwapState({
        loading: true,
        facultyId: selectedFacultyId,
        slots: [],
        error: "",
      });
      setSelectedSwapId("");

      try {
        const { data, error } = await supabase
          .from("timetables")
          .select(
            "id, day_of_week, start_period, duration, block_id, subject, section, room"
          )
          .eq("faculty_id", selectedFacultyId)
          .order("start_period", { ascending: true });

        if (!active) return;
        if (error) {
          setSwapState({
            loading: false,
            facultyId: selectedFacultyId,
            slots: [],
            error: error.message,
          });
          return;
        }

        // Map timetable rows to upcoming dates in the next 7 days
        const upcoming = [];
        for (const row of data || []) {
          const matchingDates = dayMap.get(row.day_of_week) || [];
          for (const d of matchingDates) {
            const classTime = checkTwoHourCutoff(d.iso, row.start_period);
            if (
              classTime.minutesUntilStart !== null &&
              classTime.minutesUntilStart <= 0
            ) {
              continue;
            }
            upcoming.push({
              ...row,
              upcomingIso: d.iso,
              upcomingLabel: d.label,
            });
          }
        }

        upcoming.sort((a, b) => {
          if (a.upcomingIso !== b.upcomingIso) {
            return a.upcomingIso.localeCompare(b.upcomingIso);
          }
          return a.start_period - b.start_period;
        });

        setSwapState({
          loading: false,
          facultyId: selectedFacultyId,
          slots: upcoming,
          error: "",
        });
        if (upcoming.length > 0) {
          setSelectedSwapId(upcoming[0].id);
        }
      } catch {
        if (!active) return;
        setSwapState({
          loading: false,
          facultyId: selectedFacultyId,
          slots: [],
          error: "Could not load colleague's timetable for swap.",
        });
      }
    }

    loadColleagueClasses();

    return () => {
      active = false;
    };
  }, [mode, selectedFacultyId]);

  async function handleSplitLab() {
    setSplitMode(true);
    setSplitLoading(true);
    setSplitError("");

    try {
      const periods = Array.from(
        { length: duration },
        (_, idx) => startPeriod + idx
      );

      const headers = await getAuthHeaders();
      const results = await Promise.all(
        periods.map(async (p) => {
          const params = new URLSearchParams({
            timetable_id: timetableId,
            date: dateStr,
            start_period: String(p),
            duration: "1",
          });
          const res = await fetch(`/api/match?${params.toString()}`, {
            headers,
          });
          const data = await res.json();
          const list = data.ok ? data.matches || [] : [];
          return {
            period: p,
            matches: list,
            error: !res.ok || !data.ok ? data.error || "Match failed" : "",
            choice: list.length > 0 ? "broadcast" : "escalate",
            substituteId: list.length > 0 ? list[0].id : "",
          };
        })
      );

      setSplitSlots(results);
    } catch {
      setSplitError("Failed to compute 1-hour split matches.");
    } finally {
      setSplitLoading(false);
    }
  }

  function updateSplitSlot(period, patch) {
    setSplitSlots((prev) =>
      prev.map((item) =>
        item.period === period ? { ...item, ...patch } : item
      )
    );
  }

  async function handleEscalateFullBlock(isEmergencyFlag = false) {
    setSubmitting(true);
    setSubmitError("");

    try {
      const payload = {
        timetable_id: timetableId,
        requester_id: requesterId,
        substitute_id: null,
        date: dateStr,
        start_period: startPeriod,
        duration,
        mode: "direct",
        swap_timetable_id: null,
        status: "escalated",
        is_emergency: isEmergencyFlag || isEmergency,
        handover_note: handoverNote.trim() || null,
        expires_at: null,
      };

      const { error } = await supabase
        .from("substitution_requests")
        .insert(payload);

      if (error) {
        setSubmitError(error.message);
        return;
      }

      onSuccess(
        isEmergencyFlag
          ? `Emergency escalation sent to HOD for ${slot.subject} (${formatPeriodRange(
              startPeriod,
              duration
            )} on ${formatShortDate(dateStr)}).`
          : `Full block (${slot.subject}, ${formatPeriodRange(
              startPeriod,
              duration
            )}) escalated to HOD.`
      );
    } catch {
      setSubmitError("Failed to escalate request. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitSplitRequests() {
    setSubmitting(true);
    setSubmitError("");

    const rows = [];
    for (const item of splitSlots) {
      if (item.choice === "direct" && !item.substituteId) {
        setSubmitError(`Select a colleague for Period ${item.period}.`);
        setSubmitting(false);
        return;
      }

      const rowMode = item.choice === "escalate" ? "direct" : item.choice;
      const rowStatus = item.choice === "escalate" ? "escalated" : "pending";
      const rowSubId = item.choice === "direct" ? item.substituteId : null;
      const rowExpires =
        item.choice === "direct"
          ? computeDynamicExpiry(dateStr, item.period)
          : null;

      rows.push({
        timetable_id: timetableId,
        requester_id: requesterId,
        substitute_id: rowSubId,
        date: dateStr,
        start_period: item.period,
        duration: 1,
        mode: rowMode,
        swap_timetable_id: null,
        status: rowStatus,
        is_emergency: isEmergency,
        handover_note: handoverNote.trim() || null,
        expires_at: rowExpires,
      });
    }

    try {
      const { error } = await supabase
        .from("substitution_requests")
        .insert(rows);

      if (error) {
        setSubmitError(error.message);
        return;
      }

      onSuccess(
        `Sent ${rows.length} split 1-hour substitution request${
          rows.length === 1 ? "" : "s"
        } for ${slot.subject}.`
      );
    } catch {
      setSubmitError("Failed to submit split lab requests.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitNormalRequest() {
    setSubmitting(true);
    setSubmitError("");

    if ((mode === "direct" || mode === "swap") && !selectedFacultyId) {
      setSubmitError("Please select a colleague from the ranked list.");
      setSubmitting(false);
      return;
    }

    if (mode === "swap" && !selectedSwapId) {
      setSubmitError(
        "Please choose one of the colleague's upcoming classes to swap."
      );
      setSubmitting(false);
      return;
    }

    const expiresAt =
      mode === "broadcast" ? null : computeDynamicExpiry(dateStr, startPeriod);

    const payload = {
      timetable_id: timetableId,
      requester_id: requesterId,
      substitute_id: mode === "broadcast" ? null : selectedFacultyId,
      date: dateStr,
      start_period: startPeriod,
      duration,
      mode,
      swap_timetable_id: mode === "swap" ? selectedSwapId : null,
      status: "pending",
      is_emergency: isEmergency,
      handover_note: handoverNote.trim() || null,
      expires_at: expiresAt,
    };

    try {
      const { error } = await supabase
        .from("substitution_requests")
        .insert(payload);

      if (error) {
        setSubmitError(error.message);
        return;
      }

      const modeLabel = isEmergency
        ? "Emergency request (routed to faculty + HOD)"
        : mode === "direct"
          ? "Direct request"
          : mode === "swap"
            ? "Mutual swap request"
            : "Broadcast request";

      onSuccess(
        `${modeLabel} sent for ${slot.subject} (${formatPeriodRange(
          startPeriod,
          duration
        )} on ${formatShortDate(dateStr)}).`
      );
    } catch {
      setSubmitError("Failed to submit substitution request.");
    } finally {
      setSubmitting(false);
    }
  }

  const showZeroMatchLabFallback =
    !matchState.loading &&
    !matchState.error &&
    matchState.zeroMatches &&
    duration > 1;

  const showZeroMatchSingleFallback =
    !matchState.loading &&
    !matchState.error &&
    matchState.zeroMatches &&
    duration === 1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="request-modal-title"
    >
      <div
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 bg-slate-50/80 px-6 py-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2
                id="request-modal-title"
                className="text-lg font-bold text-slate-900"
              >
                Request Substitution
              </h2>
              {isLab && (
                <span className="inline-flex items-center rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-semibold text-indigo-800">
                  Lab &bull; {duration} hrs
                </span>
              )}
              {isEmergency && (
                <span className="inline-flex items-center rounded-full border border-rose-300 bg-rose-100 px-2.5 py-0.5 text-xs font-bold text-rose-800">
                  Emergency (&lt; 2 hrs)
                </span>
              )}
            </div>
            <p className="mt-0.5 text-sm font-medium text-slate-700">
              {slot.subject}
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
          {/* Class Details Summary */}
          <dl className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
                Date
              </dt>
              <dd className="mt-0.5 font-medium text-slate-900">
                {formatShortDate(dateStr)}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
                Day
              </dt>
              <dd className="mt-0.5 font-medium text-slate-900">
                {slot.day_of_week}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
                Period{duration > 1 ? "s" : ""}
              </dt>
              <dd className="mt-0.5 font-medium text-slate-900">
                {formatPeriodRange(startPeriod, duration)}{" "}
                <span className="text-xs font-normal text-slate-500">
                  ({formatPeriodTime(startPeriod)})
                </span>
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
                Section
              </dt>
              <dd className="mt-0.5 font-medium text-slate-900">
                {slot.section}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
                Room
              </dt>
              <dd className="mt-0.5 font-medium text-slate-900">
                {slot.room || "TBD"}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
                Duration
              </dt>
              <dd className="mt-0.5 font-medium text-slate-900">
                {duration} hr{duration === 1 ? "" : "s"}
              </dd>
            </div>
          </dl>

          {/* Already Substituted Notice */}
          {slot.substitution && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              Note: This slot already has an accepted substitute (
              <strong>{slot.substitution.substitute_name}</strong>).
            </div>
          )}

          {/* 1. 2-Hour Emergency Dual-Routing Banner */}
          {isEmergency && (
            <div className="rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-950">
              <p className="font-semibold">
                Emergency (&lt; 2 hrs) &mdash; Dual Routing Active
              </p>
              <p className="mt-1 text-rose-900">
                {minutesUntilStart !== null && minutesUntilStart < 0
                  ? `This class started ${Math.abs(
                      minutesUntilStart
                    )} minute(s) ago.`
                  : `This class starts in ${minutesUntilStart} minute(s) (under 2 hours).`}{" "}
                Submitting routes this request simultaneously to the suitable
                ranked faculty below <strong>and</strong> immediately alerts the
                HOD dashboard for monitoring, approval, or force-assignment.
              </p>
            </div>
          )}

          {/* 2. Loading / Error States for /api/match */}
          {matchState.loading && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-8 text-center text-sm text-slate-500">
              Ranking eligible free faculty...
            </div>
          )}

          {matchState.error && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700"
            >
              {matchState.error}
            </div>
          )}

          {/* 3. Zero-Match Single Period Fallback */}
          {showZeroMatchSingleFallback && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
              <p className="font-semibold">No eligible faculty available</p>
              <p className="mt-1 text-amber-900">
                All department faculty are busy, on leave, or marked unavailable
                for this period. You can escalate this slot directly to the HOD.
              </p>
            </div>
          )}

          {/* 4. Multi-Period Lab Fallback */}
          {showZeroMatchLabFallback && (
            <div className="space-y-4">
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
                <p className="font-semibold">
                  No faculty are free for all {duration} continuous hours. How
                  would you like to proceed?
                </p>
                <p className="mt-1 text-xs text-amber-800">
                  Multi-period labs are matched as one indivisible block first.
                  Choose below to split into 1-hour slots or escalate the entire
                  lab block to the HOD.
                </p>

                <div className="mt-3 flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    disabled={splitLoading || submitting}
                    onClick={handleSplitLab}
                    className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
                  >
                    {splitLoading
                      ? "Checking each hour..."
                      : "Split into 1-hour periods"}
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleEscalateFullBlock(false)}
                    className="rounded-lg border border-amber-400 bg-white px-3.5 py-2 text-xs font-semibold text-amber-900 transition hover:bg-amber-100 disabled:opacity-60 cursor-pointer"
                  >
                    Escalate Full Block to HOD
                  </button>
                </div>
              </div>

              {splitError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {splitError}
                </div>
              )}

              {splitMode && !splitLoading && splitSlots.length > 0 && (
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                  <h3 className="text-xs font-semibold tracking-wider text-slate-600 uppercase">
                    Configure Each 1-Hour Slot
                  </h3>
                  {splitSlots.map((item) => (
                    <div
                      key={item.period}
                      className="rounded-xl border border-slate-200 bg-white p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-sm font-semibold text-slate-900">
                          Period {item.period}{" "}
                          <span className="text-xs font-normal text-slate-500">
                            ({formatPeriodTime(item.period)})
                          </span>
                        </div>
                        <span className="text-xs text-slate-500">
                          {item.matches.length} free faculty
                        </span>
                      </div>

                      {item.error && (
                        <p className="mt-1 text-xs text-red-600">
                          {item.error}
                        </p>
                      )}

                      <div className="mt-2.5 flex flex-wrap gap-2">
                        {item.matches.length > 0 && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                updateSplitSlot(item.period, {
                                  choice: "broadcast",
                                })
                              }
                              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                                item.choice === "broadcast"
                                  ? "border-indigo-600 bg-indigo-50 text-indigo-700"
                                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                              }`}
                            >
                              Broadcast ({item.matches.length})
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateSplitSlot(item.period, {
                                  choice: "direct",
                                  substituteId:
                                    item.substituteId || item.matches[0].id,
                                })
                              }
                              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                                item.choice === "direct"
                                  ? "border-indigo-600 bg-indigo-50 text-indigo-700"
                                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                              }`}
                            >
                              Direct Match
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            updateSplitSlot(item.period, { choice: "escalate" })
                          }
                          className={`rounded-md border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                            item.choice === "escalate"
                              ? "border-amber-500 bg-amber-50 text-amber-800"
                              : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                          }`}
                        >
                          Escalate to HOD
                        </button>
                      </div>

                      {item.choice === "direct" && item.matches.length > 0 && (
                        <select
                          value={item.substituteId}
                          onChange={(e) =>
                            updateSplitSlot(item.period, {
                              substituteId: e.target.value,
                            })
                          }
                          className="mt-2.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
                        >
                          {item.matches.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name} — {m.score} pts (Credits:{" "}
                              {m.credit_balance > 0
                                ? `+${m.credit_balance}`
                                : m.credit_balance}
                              )
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 5. Mode Tabs (matches exist — also available for emergency dual routing) */}
          {!matchState.loading &&
            !matchState.error &&
            !matchState.zeroMatches && (
              <>
                <div className="flex flex-wrap gap-1.5 rounded-xl bg-slate-100 p-1">
                  {MODES.map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => {
                        setMode(tab.key);
                        setSubmitError("");
                      }}
                      className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold transition whitespace-nowrap cursor-pointer ${
                        mode === tab.key
                          ? "bg-white text-indigo-700 shadow-xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* Mode-specific helper info */}
                {mode === "direct" && (
                  <p className="text-xs text-slate-600">
                    Pick one colleague below. Auto-escalates to HOD at{" "}
                    <strong className="text-slate-800">
                      {formatExpiryPreview(expiryIsoPreview)}
                    </strong>{" "}
                    (2 hrs from now or 90 min before class, whichever comes
                    first).
                  </p>
                )}

                {mode === "swap" && (
                  <p className="text-xs text-slate-600">
                    Pick a colleague and offer one of their upcoming classes in
                    exchange. Credits stay neutral (<strong>+1 / -1</strong>{" "}
                    cancel out).
                  </p>
                )}

                {mode === "broadcast" && (
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 text-xs text-indigo-900">
                    Sends this request to all{" "}
                    <strong>{matchState.matches.length}</strong> eligible free
                    faculty listed below simultaneously. The first colleague to
                    accept claims the slot and it auto-dismisses for everyone
                    else via Realtime.
                  </div>
                )}

                {/* Ranked Eligible Faculty List */}
                <div>
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="font-semibold tracking-wider text-slate-500 uppercase">
                      {mode === "broadcast"
                        ? "Eligible Recipients"
                        : "Select Colleague (Ranked)"}
                    </span>
                    <span className="text-slate-500">
                      {matchState.matches.length} eligible
                    </span>
                  </div>

                  <div className="space-y-2">
                    {matchState.matches.map((fac, idx) => {
                      const isSelected =
                        mode !== "broadcast" && selectedFacultyId === fac.id;
                      const creditLabel =
                        fac.credit_balance > 0
                          ? `+${fac.credit_balance}`
                          : String(fac.credit_balance);

                      const cardInner = (
                        <div className="flex w-full items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-200/80 text-[10px] font-bold text-slate-700">
                                {idx + 1}
                              </span>
                              <span className="text-sm font-semibold text-slate-900">
                                {fac.name}
                              </span>
                              <span
                                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${creditBadgeClass(
                                  fac.credit_balance
                                )}`}
                              >
                                Credit: {creditLabel}
                              </span>
                            </div>
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {(fac.reasons || []).map((tag) => (
                                <span
                                  key={tag}
                                  className="rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200"
                                >
                                  {tag}
                                </span>
                              ))}
                            </div>
                          </div>

                          <div className="shrink-0 text-right">
                            <div className="text-sm font-bold text-indigo-700">
                              {fac.score} pts
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {fac.department}
                            </div>
                          </div>
                        </div>
                      );

                      return mode === "broadcast" ? (
                        <div
                          key={fac.id}
                          className="rounded-xl border border-slate-200 bg-slate-50/70 p-3"
                        >
                          {cardInner}
                        </div>
                      ) : (
                        <button
                          key={fac.id}
                          type="button"
                          onClick={() => setSelectedFacultyId(fac.id)}
                          className={`w-full rounded-xl border p-3 text-left transition cursor-pointer ${
                            isSelected
                              ? "border-indigo-500 bg-indigo-50/70 ring-2 ring-indigo-200"
                              : "border-slate-200 bg-slate-50/60 hover:border-slate-300"
                          }`}
                        >
                          {cardInner}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Mutual Swap: Colleague Upcoming Class Picker */}
                {mode === "swap" && selectedFacultyId && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                    <label
                      htmlFor="swap-class-select"
                      className="block text-xs font-semibold tracking-wider text-slate-600 uppercase"
                    >
                      Select Colleague&apos;s Class to Swap (Next 7 Days)
                    </label>
                    {swapState.loading ? (
                      <p className="mt-2 text-xs text-slate-500">
                        Loading colleague&apos;s upcoming classes...
                      </p>
                    ) : swapState.error ? (
                      <p className="mt-2 text-xs text-red-600">
                        {swapState.error}
                      </p>
                    ) : swapState.slots.length === 0 ? (
                      <p className="mt-2 text-xs text-amber-700">
                        No upcoming classes found for this colleague in the next
                        7 days.
                      </p>
                    ) : (
                      <select
                        id="swap-class-select"
                        value={selectedSwapId}
                        onChange={(e) => setSelectedSwapId(e.target.value)}
                        className="mt-2 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
                      >
                        {swapState.slots.map((s) => (
                          <option
                            key={`${s.id}-${s.upcomingIso}`}
                            value={s.id}
                          >
                            {s.upcomingLabel} &bull;{" "}
                            {formatPeriodRange(s.start_period, s.duration)} —{" "}
                            {s.subject} ({s.section}, {s.room || "TBD"})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}
              </>
            )}

          {/* Optional Handover Note (always available) */}
          <div>
            <label
              htmlFor="handover-note"
              className="block text-xs font-semibold tracking-wider text-slate-600 uppercase"
            >
              Handover Note{" "}
              <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <textarea
              id="handover-note"
              rows={2}
              maxLength={400}
              value={handoverNote}
              onChange={(e) => setHandoverNote(e.target.value)}
              placeholder="Topic to cover, slide link, or lab manual instructions..."
              className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
            />
          </div>

          {submitError && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
            >
              {submitError}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-200 bg-slate-50/80 px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 cursor-pointer"
          >
            Cancel
          </button>

          {showZeroMatchSingleFallback ? (
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleEscalateFullBlock(isEmergency)}
              className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-amber-700 disabled:opacity-60 cursor-pointer"
            >
              {submitting
                ? "Escalating..."
                : isEmergency
                  ? "Emergency — Escalate to HOD"
                  : "Escalate to HOD"}
            </button>
          ) : showZeroMatchLabFallback ? (
            splitMode && !splitLoading && splitSlots.length > 0 ? (
              <button
                type="button"
                disabled={submitting}
                onClick={handleSubmitSplitRequests}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
              >
                {submitting
                  ? "Sending Split Requests..."
                  : `Send ${splitSlots.length} Split Requests`}
              </button>
            ) : null
          ) : (
            !matchState.loading &&
            !matchState.error &&
            !matchState.zeroMatches && (
              <>
                {isEmergency && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleEscalateFullBlock(true)}
                    className="rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2 text-sm font-semibold text-rose-800 transition hover:bg-rose-100 disabled:opacity-60 cursor-pointer"
                  >
                    HOD Only
                  </button>
                )}
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleSubmitNormalRequest}
                  className={`rounded-lg px-4 py-2 text-sm font-semibold text-white shadow-sm transition disabled:opacity-60 cursor-pointer ${
                    isEmergency
                      ? "bg-rose-600 hover:bg-rose-700"
                      : "bg-indigo-600 hover:bg-indigo-700"
                  }`}
                >
                  {submitting
                    ? "Sending..."
                    : isEmergency
                      ? mode === "broadcast"
                        ? `Send Emergency to ${matchState.matches.length} Faculty + HOD`
                        : "Send Emergency Request + Alert HOD"
                      : mode === "direct"
                        ? "Send Direct Request"
                        : mode === "swap"
                          ? "Send Swap Request"
                          : `Broadcast to ${matchState.matches.length} Faculty`}
                </button>
              </>
            )
          )}
        </div>
      </div>
    </div>
  );
}
