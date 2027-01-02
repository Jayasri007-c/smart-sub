"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import {
  checkTwoHourCutoff,
  formatPeriodRange,
  formatPeriodTime,
  formatShortDate,
  toLocalISODate,
} from "@/lib/periodTimes";

const DAILY_ACCEPT_CAP = 2;

function rangesOverlap(startA, durationA, startB, durationB) {
  const endA = startA + durationA - 1;
  const endB = startB + durationB - 1;
  return startA <= endB && startB <= endA;
}

function getWeekdayFromIso(dateStr) {
  if (!dateStr) return "";
  const parts = String(dateStr).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return "";
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return d.toLocaleDateString("en-US", { weekday: "long" });
}

function formatFriendlyRpcError(error) {
  const msg = String(error?.message || "Action failed. Please try again.");
  if (msg.toLowerCase().includes("no longer pending")) {
    return "This slot was just accepted or updated by someone else.";
  }
  return msg;
}

function formatExpiryLabel(isoStr) {
  if (!isoStr) return null;
  const d = new Date(isoStr);
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function NotificationFeed({ currentUser, onChange }) {
  const userId = currentUser?.id;
  const [todayIso, setTodayIso] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => {
      setTodayIso(toLocalISODate(new Date()));
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  const [tab, setTab] = useState("actionable");
  const [expandedGroups, setExpandedGroups] = useState({});
  const [busyId, setBusyId] = useState(null);
  const [rejectingId, setRejectingId] = useState(null);
  const [rejectReason, setRejectReason] = useState("");
  const [feedback, setFeedback] = useState(null);

  const [feedState, setFeedState] = useState({
    loading: true,
    pendingRequests: [],
    activeRequests: [],
    ownTimetables: [],
    leaves: [],
    unavailability: [],
    userMap: new Map(),
    timetableMap: new Map(),
    error: "",
  });

  const loadFeed = useCallback(
    async ({ silent = false } = {}) => {
      if (!userId || !todayIso) return;
      if (!silent) {
        setFeedState((prev) => ({ ...prev, loading: true, error: "" }));
      }

      try {
        const [
          pendingRes,
          activeRes,
          usersRes,
          timetablesRes,
          leavesRes,
          unavailRes,
        ] = await Promise.all([
          supabase
            .from("substitution_requests")
            .select(
              "id, leave_id, timetable_id, requester_id, substitute_id, date, start_period, duration, mode, swap_timetable_id, status, is_emergency, rejected_by, rejection_reasons, handover_note, created_at, expires_at"
            )
            .eq("status", "pending")
            .order("is_emergency", { ascending: false })
            .order("date", { ascending: true })
            .order("start_period", { ascending: true }),
          supabase
            .from("substitution_requests")
            .select(
              "id, leave_id, timetable_id, requester_id, substitute_id, date, start_period, duration, mode, swap_timetable_id, status, is_emergency, rejected_by, handover_note, created_at, expires_at"
            )
            .in("status", ["accepted", "pending_hod"])
            .gte("date", todayIso)
            .or(`requester_id.eq.${userId},substitute_id.eq.${userId}`)
            .order("date", { ascending: true })
            .order("start_period", { ascending: true }),
          supabase.from("users").select("id, name, department"),
          supabase
            .from("timetables")
            .select(
              "id, faculty_id, day_of_week, start_period, duration, block_id, subject, section, room"
            ),
          supabase
            .from("leaves")
            .select("id, faculty_id, start_date, end_date, status")
            .eq("faculty_id", userId)
            .in("status", ["approved", "pending"]),
          supabase
            .from("unavailability")
            .select("id, faculty_id, date, period")
            .eq("faculty_id", userId)
            .gte("date", todayIso),
        ]);

        const firstErr =
          pendingRes.error ||
          activeRes.error ||
          usersRes.error ||
          timetablesRes.error ||
          leavesRes.error ||
          unavailRes.error;

        if (firstErr) {
          setFeedState((prev) => ({
            ...prev,
            loading: false,
            error: firstErr.message,
          }));
          return;
        }

        const allTimetables = timetablesRes.data || [];
        const userMap = new Map((usersRes.data || []).map((u) => [u.id, u]));
        const timetableMap = new Map(allTimetables.map((t) => [t.id, t]));
        const ownTimetables = allTimetables.filter(
          (t) => t.faculty_id === userId
        );

        setFeedState({
          loading: false,
          pendingRequests: pendingRes.data || [],
          activeRequests: activeRes.data || [],
          ownTimetables,
          leaves: leavesRes.data || [],
          unavailability: unavailRes.data || [],
          userMap,
          timetableMap,
          error: "",
        });
      } catch {
        setFeedState((prev) => ({
          ...prev,
          loading: false,
          error: "Unable to load substitution requests from Supabase.",
        }));
      }
    },
    [userId, todayIso]
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      loadFeed();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadFeed]);

  // Realtime auto-dismiss & live sync
  useEffect(() => {
    if (!userId) return;

    const channel = supabase
      .channel(`faculty-feed-${userId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "substitution_requests" },
        (payload) => {
          if (payload.eventType === "DELETE" && payload.old?.id) {
            setFeedState((prev) => ({
              ...prev,
              pendingRequests: prev.pendingRequests.filter(
                (r) => r.id !== payload.old.id
              ),
            }));
          } else if (
            payload.eventType === "UPDATE" &&
            payload.new?.id &&
            payload.new.status !== "pending"
          ) {
            setFeedState((prev) => ({
              ...prev,
              pendingRequests: prev.pendingRequests.filter(
                (r) => r.id !== payload.new.id
              ),
            }));
          }

          loadFeed({ silent: true });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [userId, loadFeed]);

  // Guardrails: strict filtering, rejected_by hiding, daily cap (emergencies exempt), leave grouping
  const { feedItems, actionableCount, mutedDates, pendingHodCount } =
    useMemo(() => {
      const {
        pendingRequests,
        activeRequests,
        ownTimetables,
        leaves,
        unavailability,
      } = feedState;

      const coveringSubsByDate = new Map();
      let hodPendingCount = 0;

      for (const sub of activeRequests) {
        if (sub.status === "pending_hod") hodPendingCount += 1;
        if (sub.substitute_id !== userId) continue;
        if (!coveringSubsByDate.has(sub.date)) {
          coveringSubsByDate.set(sub.date, []);
        }
        coveringSubsByDate.get(sub.date).push(sub);
      }

      const mutedDateSet = new Set();
      const visibleRequests = [];

      for (const req of pendingRequests) {
        // Hide any request this faculty member has already rejected
        if (Array.isArray(req.rejected_by) && req.rejected_by.includes(userId)) {
          continue;
        }

        // Direct or Mutual Swap addressed to THIS faculty
        if (req.mode === "direct" || req.mode === "swap") {
          if (req.substitute_id === userId) {
            visibleRequests.push(req);
          }
          continue;
        }

        // Broadcast (or dual-routed Emergency) filtering
        if (req.mode === "broadcast" || req.is_emergency) {
          if (req.requester_id === userId) continue;

          const reqStart = Number(req.start_period);
          const reqDur = Math.max(1, Number(req.duration) || 1);
          const reqEnd = reqStart + reqDur - 1;
          const reqDay = getWeekdayFromIso(req.date);

          // Daily Accept Cap (2+ accepted/pending_hod classes on that date -> mute normal broadcasts; emergencies bypass mute)
          const acceptedOnDate = coveringSubsByDate.get(req.date) || [];
          if (!req.is_emergency && acceptedOnDate.length >= DAILY_ACCEPT_CAP) {
            mutedDateSet.add(req.date);
            continue;
          }

          // Leave check
          const onLeave = leaves.some(
            (l) => l.start_date <= req.date && req.date <= l.end_date
          );
          if (onLeave) continue;

          // Unavailability check
          const markedUnavailable = unavailability.some(
            (u) =>
              u.date === req.date &&
              Number(u.period) >= reqStart &&
              Number(u.period) <= reqEnd
          );
          if (markedUnavailable) continue;

          // Own timetable conflict check
          const teachingConflict = ownTimetables.some(
            (t) =>
              t.day_of_week === reqDay &&
              rangesOverlap(
                reqStart,
                reqDur,
                Number(t.start_period),
                Math.max(1, Number(t.duration) || 1)
              )
          );
          if (teachingConflict) continue;

          // Already covering an accepted or pending_hod substitution overlapping that time
          const coveringConflict = acceptedOnDate.some((sub) =>
            rangesOverlap(
              reqStart,
              reqDur,
              Number(sub.start_period),
              Math.max(1, Number(sub.duration) || 1)
            )
          );
          if (coveringConflict) continue;

          visibleRequests.push(req);
        }
      }

      // Group non-emergency broadcast requests sharing (leave_id, requester_id)
      const leaveBuckets = new Map();
      const standalone = [];

      for (const req of visibleRequests) {
        if (!req.is_emergency && req.mode === "broadcast" && req.leave_id) {
          const groupKey = `${req.leave_id}|${req.requester_id}`;
          if (!leaveBuckets.has(groupKey)) leaveBuckets.set(groupKey, []);
          leaveBuckets.get(groupKey).push(req);
        } else {
          standalone.push({ type: "single", key: req.id, req });
        }
      }

      const items = [...standalone];
      for (const [groupKey, groupReqs] of leaveBuckets.entries()) {
        if (groupReqs.length >= 2) {
          items.push({
            type: "leave_group",
            key: groupKey,
            leaveId: groupReqs[0].leave_id,
            requesterId: groupReqs[0].requester_id,
            requests: groupReqs,
          });
        } else {
          items.push({
            type: "single",
            key: groupReqs[0].id,
            req: groupReqs[0],
          });
        }
      }

      // Pin emergencies at the very top, then sort by earliest date/period
      items.sort((a, b) => {
        const reqA = a.type === "single" ? a.req : a.requests[0];
        const reqB = b.type === "single" ? b.req : b.requests[0];
        const emA = reqA.is_emergency ? 0 : 1;
        const emB = reqB.is_emergency ? 0 : 1;
        if (emA !== emB) return emA - emB;
        if (reqA.date !== reqB.date) return reqA.date.localeCompare(reqB.date);
        return Number(reqA.start_period) - Number(reqB.start_period);
      });

      return {
        feedItems: items,
        actionableCount: visibleRequests.length,
        mutedDates: [...mutedDateSet].sort(),
        pendingHodCount: hodPendingCount,
      };
    }, [feedState, userId]);

  function toggleGroup(groupKey) {
    setExpandedGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  }

  async function handleClaim(req) {
    setBusyId(req.id);
    setFeedback(null);

    try {
      const { error } = await supabase.rpc("claim_substitution", {
        p_request_id: req.id,
        p_substitute_id: userId,
      });

      if (error) {
        setFeedback({ type: "error", message: formatFriendlyRpcError(error) });
        await loadFeed({ silent: true });
        return;
      }

      setFeedState((prev) => ({
        ...prev,
        pendingRequests: prev.pendingRequests.filter((r) => r.id !== req.id),
      }));

      setFeedback({
        type: "success",
        message:
          "Accepted and sent to HOD for final approval! Your timetable and credits will update once approved.",
      });
      await loadFeed({ silent: true });
      if (typeof onChange === "function") onChange();
    } catch (err) {
      setFeedback({ type: "error", message: formatFriendlyRpcError(err) });
    } finally {
      setBusyId(null);
    }
  }

  async function handleAcceptSwap(req) {
    setBusyId(req.id);
    setFeedback(null);

    try {
      const { error } = await supabase.rpc("accept_mutual_swap", {
        p_request_id: req.id,
        p_substitute_id: userId,
      });

      if (error) {
        setFeedback({ type: "error", message: formatFriendlyRpcError(error) });
        await loadFeed({ silent: true });
        return;
      }

      setFeedState((prev) => ({
        ...prev,
        pendingRequests: prev.pendingRequests.filter((r) => r.id !== req.id),
      }));

      setFeedback({
        type: "success",
        message:
          "Mutual swap accepted and sent to HOD for final approval (credits stay neutral).",
      });
      await loadFeed({ silent: true });
      if (typeof onChange === "function") onChange();
    } catch (err) {
      setFeedback({ type: "error", message: formatFriendlyRpcError(err) });
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmReject(req) {
    setBusyId(req.id);
    setFeedback(null);

    try {
      const { data, error } = await supabase.rpc("reject_substitution", {
        p_request_id: req.id,
        p_actor_id: userId,
        p_reason: rejectReason.trim() || null,
      });

      if (error) {
        setFeedback({ type: "error", message: formatFriendlyRpcError(error) });
        return;
      }

      setRejectingId(null);
      setRejectReason("");
      setFeedState((prev) => ({
        ...prev,
        pendingRequests: prev.pendingRequests.filter((r) => r.id !== req.id),
      }));

      const msg =
        data?.action === "rerouted_to_pool"
          ? "Request declined — automatically re-routed to other eligible faculty."
          : data?.action === "escalated_to_hod"
            ? "Swap request declined — escalated to HOD for assignment."
            : "Request declined and hidden from your feed. It remains open for other eligible faculty.";

      setFeedback({ type: "success", message: msg });
      await loadFeed({ silent: true });
      if (typeof onChange === "function") onChange();
    } catch (err) {
      setFeedback({ type: "error", message: formatFriendlyRpcError(err) });
    } finally {
      setBusyId(null);
    }
  }

  async function handleWithdraw(req) {
    setBusyId(req.id);
    setFeedback(null);

    try {
      const { data, error } = await supabase.rpc("withdraw_substitution", {
        p_request_id: req.id,
        p_actor_id: userId,
      });

      if (error) {
        setFeedback({ type: "error", message: formatFriendlyRpcError(error) });
        return;
      }

      const actionText =
        data?.action === "cancelled"
          ? data?.credits_reversed
            ? "Substitution cancelled and credits reversed."
            : "Substitution cancelled."
          : data?.credits_reversed
            ? "Backed out — slot re-entered the Open Broadcast Pool and credits reversed."
            : "Backed out — slot re-entered the Open Broadcast Pool.";

      setFeedback({
        type: "success",
        message: req.mode === "swap" ? "Mutual swap withdrawn." : actionText,
      });
      await loadFeed({ silent: true });
      if (typeof onChange === "function") onChange();
    } catch (err) {
      setFeedback({ type: "error", message: formatFriendlyRpcError(err) });
    } finally {
      setBusyId(null);
    }
  }

  function renderRequestRow(req, { compact = false } = {}) {
    const requester = feedState.userMap.get(req.requester_id);
    const tt = feedState.timetableMap.get(req.timetable_id);
    const swapTt = req.swap_timetable_id
      ? feedState.timetableMap.get(req.swap_timetable_id)
      : null;
    const isBusy = busyId === req.id;
    const isRejecting = rejectingId === req.id;
    const isLab = Number(req.duration) > 1;
    const isEmergency = Boolean(req.is_emergency);
    const expiryLabel = formatExpiryLabel(req.expires_at);

    const modeBadge =
      req.mode === "direct"
        ? {
            label: "Direct Match",
            cls: "bg-indigo-100 text-indigo-800 border-indigo-200",
          }
        : req.mode === "swap"
          ? {
              label: "Mutual Swap",
              cls: "bg-purple-100 text-purple-800 border-purple-200",
            }
          : {
              label: "Broadcast Pool",
              cls: "bg-emerald-100 text-emerald-800 border-emerald-200",
            };

    return (
      <div
        key={req.id}
        className={`rounded-xl border p-4 ${
          isEmergency
            ? "border-rose-300 bg-rose-50/70"
            : compact
              ? "border-slate-200 bg-slate-50/80"
              : "border-slate-200 bg-white"
        }`}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {isEmergency && (
                <span className="rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-bold tracking-wide text-white uppercase">
                  Emergency
                </span>
              )}
              {!compact && (
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${modeBadge.cls}`}
                >
                  {modeBadge.label}
                </span>
              )}
              {isLab && (
                <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-800">
                  Lab &bull; {req.duration} hrs
                </span>
              )}
              <span className="text-sm font-semibold text-slate-900">
                {tt?.subject || "Scheduled Class"}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-600">
              {!compact && (
                <span>
                  From:{" "}
                  <strong className="text-slate-800">
                    {requester?.name || "Faculty"}
                  </strong>
                </span>
              )}
              <span>
                {formatShortDate(req.date)} ({getWeekdayFromIso(req.date)})
              </span>
              <span>
                {formatPeriodRange(req.start_period, req.duration)} (
                {formatPeriodTime(req.start_period)})
              </span>
              <span>{tt?.section || "—"}</span>
              <span>{tt?.room || "TBD"}</span>
            </div>

            {req.mode === "swap" && swapTt && (
              <div className="mt-1.5 inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-purple-200 bg-purple-50 px-2.5 py-1 text-xs text-purple-900">
                <span className="font-semibold">In exchange for your:</span>
                <span>
                  {swapTt.subject} ({swapTt.day_of_week}{" "}
                  {formatPeriodRange(swapTt.start_period, swapTt.duration)}{" "}
                  &bull; {swapTt.section})
                </span>
              </div>
            )}

            {req.handover_note && (
              <p className="text-xs text-slate-600">
                <span className="font-medium text-slate-700">Note:</span>{" "}
                {req.handover_note}
              </p>
            )}

            {expiryLabel && req.mode !== "broadcast" && !isEmergency && (
              <p className="text-[11px] text-amber-700">
                Auto-escalates to HOD at {expiryLabel}
              </p>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {req.mode === "swap" ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleAcceptSwap(req)}
                className="rounded-lg bg-purple-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-purple-700 disabled:opacity-60 cursor-pointer"
              >
                {isBusy && !isRejecting ? "Accepting..." : "Accept Swap"}
              </button>
            ) : (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleClaim(req)}
                className={`rounded-lg px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition disabled:opacity-60 cursor-pointer ${
                  isEmergency
                    ? "bg-rose-600 hover:bg-rose-700"
                    : "bg-emerald-600 hover:bg-emerald-700"
                }`}
              >
                {isBusy && !isRejecting
                  ? "Submitting..."
                  : req.mode === "direct"
                    ? "Accept"
                    : "Accept"}
              </button>
            )}

            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                if (isRejecting) {
                  setRejectingId(null);
                  setRejectReason("");
                } else {
                  setRejectingId(req.id);
                  setRejectReason("");
                }
              }}
              className="rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-50 disabled:opacity-60 cursor-pointer"
            >
              Reject
            </button>
          </div>
        </div>

        {/* Inline Optional Rejection Reason */}
        {isRejecting && (
          <div className="mt-3 flex flex-col gap-2 rounded-lg border border-rose-200 bg-white p-3 sm:flex-row sm:items-center">
            <input
              type="text"
              maxLength={160}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Optional short reason for rejecting (e.g., invigilation, meeting)..."
              className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-rose-400 focus:ring-2 focus:ring-rose-200"
            />
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleConfirmReject(req)}
                className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-700 disabled:opacity-60 cursor-pointer"
              >
                {isBusy ? "Rejecting..." : "Confirm Reject"}
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  setRejectingId(null);
                  setRejectReason("");
                }}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      {/* Header & Tabs */}
      <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2.5">
          <h2 className="text-lg font-semibold text-slate-900">
            Requests &amp; Coverage Feed
          </h2>
          <span
            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold ${
              actionableCount > 0
                ? "bg-indigo-600 text-white"
                : "bg-slate-100 text-slate-600"
            }`}
          >
            {actionableCount}
          </span>
        </div>

        <div className="flex gap-1.5 rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setTab("actionable")}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
              tab === "actionable"
                ? "bg-white text-indigo-700 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Actionable ({actionableCount})
          </button>
          <button
            type="button"
            onClick={() => setTab("accepted")}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
              tab === "accepted"
                ? "bg-white text-indigo-700 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Active &amp; Pending HOD ({feedState.activeRequests.length})
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          role={feedback.type === "error" ? "alert" : "status"}
          className={`mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-sm ${
            feedback.type === "error"
              ? "border-red-200 bg-red-50 text-red-700"
              : "border-emerald-200 bg-emerald-50 text-emerald-800"
          }`}
        >
          <span>{feedback.message}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-semibold opacity-80 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {feedState.error && (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">
          {feedState.error}
        </div>
      )}

      {/* Daily Accept Cap Muted Notice */}
      {tab === "actionable" && mutedDates.length > 0 && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
          <strong className="text-slate-800">Broadcasts paused</strong> for{" "}
          {mutedDates.map(formatShortDate).join(", ")} &mdash; you already
          accepted {DAILY_ACCEPT_CAP}+ classes on{" "}
          {mutedDates.length === 1 ? "that day" : "those days"}. Direct, swap,
          and emergency requests are still shown.
        </div>
      )}

      {tab === "actionable" && pendingHodCount > 0 && (
        <div className="mt-4 rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-2.5 text-xs text-indigo-900">
          You have <strong>{pendingHodCount}</strong> request
          {pendingHodCount === 1 ? "" : "s"} awaiting final HOD approval (check{" "}
          <button
            type="button"
            onClick={() => setTab("accepted")}
            className="font-semibold underline cursor-pointer"
          >
            Active &amp; Pending HOD
          </button>
          ).
        </div>
      )}

      {/* Content */}
      <div className="mt-4">
        {feedState.loading ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
            Loading live requests...
          </div>
        ) : tab === "actionable" ? (
          feedItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">
              All clear! No pending requests match your free periods right now.
            </div>
          ) : (
            <div className="space-y-3">
              {feedItems.map((item) => {
                if (item.type === "single") {
                  return renderRequestRow(item.req);
                }

                const requester = feedState.userMap.get(item.requesterId);
                const isExpanded = Boolean(expandedGroups[item.key]);
                const dates = [
                  ...new Set(item.requests.map((r) => r.date)),
                ].sort();
                const dateRangeLabel =
                  dates.length === 1
                    ? formatShortDate(dates[0])
                    : `${formatShortDate(dates[0])} – ${formatShortDate(
                        dates[dates.length - 1]
                      )}`;

                return (
                  <div
                    key={item.key}
                    className="overflow-hidden rounded-xl border border-emerald-200 bg-emerald-50/40"
                  >
                    <button
                      type="button"
                      onClick={() => toggleGroup(item.key)}
                      className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition hover:bg-emerald-50 cursor-pointer"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-emerald-200/80 px-2 py-0.5 text-[10px] font-semibold text-emerald-900 uppercase">
                            Grouped Leave Alert
                          </span>
                          <span className="text-sm font-semibold text-slate-900">
                            {requester?.name || "A colleague"} needs coverage
                            for {item.requests.length} classes
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-slate-600">
                          {dateRangeLabel} &bull; Click to{" "}
                          {isExpanded ? "collapse" : "expand"} and accept or
                          reject individual slots
                        </p>
                      </div>
                      <span className="shrink-0 text-xs font-semibold text-emerald-800">
                        {isExpanded ? "Hide ▲" : "View ▼"}
                      </span>
                    </button>

                    {isExpanded && (
                      <div className="space-y-2 border-t border-emerald-200/70 bg-white/80 p-3">
                        {item.requests.map((subReq) =>
                          renderRequestRow(subReq, { compact: true })
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : feedState.activeRequests.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">
            No upcoming accepted or pending-approval substitutions yet.
          </div>
        ) : (
          <div className="space-y-3">
            {feedState.activeRequests.map((req) => {
              const isCovering = req.substitute_id === userId;
              const isAwaitingHod = req.status === "pending_hod";
              const otherUser = feedState.userMap.get(
                isCovering ? req.requester_id : req.substitute_id
              );
              const tt = feedState.timetableMap.get(req.timetable_id);
              const cutoff = checkTwoHourCutoff(req.date, req.start_period);
              const isLocked = !isAwaitingHod && cutoff.isEmergency;
              const isBusy = busyId === req.id;

              return (
                <div
                  key={req.id}
                  className={`flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
                    isAwaitingHod
                      ? "border-indigo-200 bg-indigo-50/40"
                      : isCovering
                        ? "border-emerald-200 bg-emerald-50/40"
                        : "border-amber-200 bg-amber-50/40"
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {req.is_emergency && (
                        <span className="rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-bold text-white uppercase">
                          Emergency
                        </span>
                      )}
                      {isAwaitingHod ? (
                        <span className="rounded-full bg-indigo-200/80 px-2 py-0.5 text-[10px] font-semibold text-indigo-900 uppercase">
                          Awaiting HOD Approval
                        </span>
                      ) : (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                            isCovering
                              ? "bg-emerald-200/80 text-emerald-900"
                              : "bg-amber-200/80 text-amber-900"
                          }`}
                        >
                          {isCovering ? "Covering" : "Given Away"}
                        </span>
                      )}
                      {req.mode === "swap" && (
                        <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-semibold text-purple-800 uppercase">
                          Swap
                        </span>
                      )}
                      <span className="text-sm font-semibold text-slate-900">
                        {tt?.subject || "Scheduled Class"}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-600">
                      <span>
                        {isCovering ? "For:" : "Sub:"}{" "}
                        <strong className="text-slate-800">
                          {otherUser?.name || "Faculty"}
                        </strong>
                      </span>
                      <span>
                        {formatShortDate(req.date)} (
                        {getWeekdayFromIso(req.date)})
                      </span>
                      <span>
                        {formatPeriodRange(req.start_period, req.duration)} (
                        {formatPeriodTime(req.start_period)})
                      </span>
                      <span>{tt?.section || "—"}</span>
                      <span>{tt?.room || "TBD"}</span>
                    </div>

                    {isAwaitingHod && (
                      <p className="text-[11px] text-indigo-800">
                        Timetable and swap credits update only after the HOD
                        approves.
                      </p>
                    )}

                    {isLocked && (
                      <p className="text-[11px] font-medium text-amber-800">
                        Locked &mdash; under 2 hours before class start.
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={isLocked || isBusy}
                    onClick={() => handleWithdraw(req)}
                    className="shrink-0 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400 cursor-pointer"
                  >
                    {isBusy
                      ? "Processing..."
                      : isCovering
                        ? "Back Out"
                        : "Withdraw"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
