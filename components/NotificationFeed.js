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
    return "This slot was just claimed by someone else.";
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
  const [feedback, setFeedback] = useState(null);

  const [feedState, setFeedState] = useState({
    loading: true,
    pendingRequests: [],
    acceptedRequests: [],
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
          acceptedRes,
          usersRes,
          timetablesRes,
          leavesRes,
          unavailRes,
        ] = await Promise.all([
          supabase
            .from("substitution_requests")
            .select(
              "id, leave_id, timetable_id, requester_id, substitute_id, date, start_period, duration, mode, swap_timetable_id, status, handover_note, created_at, expires_at"
            )
            .eq("status", "pending")
            .order("date", { ascending: true })
            .order("start_period", { ascending: true }),
          supabase
            .from("substitution_requests")
            .select(
              "id, leave_id, timetable_id, requester_id, substitute_id, date, start_period, duration, mode, swap_timetable_id, status, handover_note, created_at, expires_at"
            )
            .eq("status", "accepted")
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
          acceptedRes.error ||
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
          acceptedRequests: acceptedRes.data || [],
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
          // Instant auto-dismiss when a pending row transitions away from 'pending'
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

  // Compute Guardrail 1 (Strict Filtering), Guardrail 3 (Daily Cap), and Guardrail 2 (Leave Grouping)
  const { feedItems, actionableCount, mutedDates } = useMemo(() => {
    const {
      pendingRequests,
      acceptedRequests,
      ownTimetables,
      leaves,
      unavailability,
    } = feedState;

    // Count how many accepted substitutions THIS faculty is covering per date
    const coveringSubsByDate = new Map();
    for (const sub of acceptedRequests) {
      if (sub.substitute_id !== userId) continue;
      if (!coveringSubsByDate.has(sub.date)) {
        coveringSubsByDate.set(sub.date, []);
      }
      coveringSubsByDate.get(sub.date).push(sub);
    }

    const mutedDateSet = new Set();
    const visibleRequests = [];

    for (const req of pendingRequests) {
      // Direct or Mutual Swap addressed to THIS faculty
      if (req.mode === "direct" || req.mode === "swap") {
        if (req.substitute_id === userId) {
          visibleRequests.push(req);
        }
        continue;
      }

      // Broadcast filtering
      if (req.mode === "broadcast") {
        if (req.requester_id === userId) continue;

        const reqStart = Number(req.start_period);
        const reqDur = Math.max(1, Number(req.duration) || 1);
        const reqEnd = reqStart + reqDur - 1;
        const reqDay = getWeekdayFromIso(req.date);

        // Guardrail 3: Daily Accept Cap (2+ accepted classes on that date -> hide broadcasts)
        const acceptedOnDate = coveringSubsByDate.get(req.date) || [];
        if (acceptedOnDate.length >= DAILY_ACCEPT_CAP) {
          mutedDateSet.add(req.date);
          continue;
        }

        // Guardrail 1a: Leave check
        const onLeave = leaves.some(
          (l) => l.start_date <= req.date && req.date <= l.end_date
        );
        if (onLeave) continue;

        // Guardrail 1b: Unavailability check
        const markedUnavailable = unavailability.some(
          (u) =>
            u.date === req.date &&
            Number(u.period) >= reqStart &&
            Number(u.period) <= reqEnd
        );
        if (markedUnavailable) continue;

        // Guardrail 1c: Own timetable conflict check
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

        // Guardrail 1d: Already covering an accepted substitution overlapping that time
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

    // Guardrail 2: Group multi-period broadcast requests sharing (leave_id, requester_id)
    const leaveBuckets = new Map();
    const standalone = [];

    for (const req of visibleRequests) {
      if (req.mode === "broadcast" && req.leave_id) {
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

    // Sort by earliest date/period
    items.sort((a, b) => {
      const reqA = a.type === "single" ? a.req : a.requests[0];
      const reqB = b.type === "single" ? b.req : b.requests[0];
      if (reqA.date !== reqB.date) return reqA.date.localeCompare(reqB.date);
      return Number(reqA.start_period) - Number(reqB.start_period);
    });

    return {
      feedItems: items,
      actionableCount: visibleRequests.length,
      mutedDates: [...mutedDateSet].sort(),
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

      // Immediately dismiss from pending list
      setFeedState((prev) => ({
        ...prev,
        pendingRequests: prev.pendingRequests.filter((r) => r.id !== req.id),
      }));

      setFeedback({
        type: "success",
        message: "Slot claimed! Your timetable and credit balance (+1) have been updated.",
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
        message: "Mutual swap accepted! Credits stay neutral (+1/-1 cancel out).",
      });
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
          ? "Substitution cancelled and credits reversed."
          : "Backed out — slot re-entered the Open Broadcast Pool and credits reversed.";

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
    const isLab = Number(req.duration) > 1;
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
        className={`flex flex-col gap-3 rounded-xl border border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between ${
          compact ? "bg-slate-50/80" : "bg-white"
        }`}
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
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
                {formatPeriodRange(swapTt.start_period, swapTt.duration)} &bull;{" "}
                {swapTt.section})
              </span>
            </div>
          )}

          {req.handover_note && (
            <p className="text-xs text-slate-600">
              <span className="font-medium text-slate-700">Note:</span>{" "}
              {req.handover_note}
            </p>
          )}

          {expiryLabel && req.mode !== "broadcast" && (
            <p className="text-[11px] text-amber-700">
              Auto-escalates to HOD at {expiryLabel}
            </p>
          )}
        </div>

        <div className="shrink-0">
          {req.mode === "swap" ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => handleAcceptSwap(req)}
              className="w-full rounded-lg bg-purple-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-purple-700 disabled:opacity-60 sm:w-auto cursor-pointer"
            >
              {isBusy ? "Accepting..." : "Accept Swap"}
            </button>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => handleClaim(req)}
              className="w-full rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-60 sm:w-auto cursor-pointer"
            >
              {isBusy
                ? "Claiming..."
                : req.mode === "direct"
                  ? "Accept Request"
                  : "Claim Slot"}
            </button>
          )}
        </div>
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
            My Accepted &amp; Active ({feedState.acceptedRequests.length})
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
          {mutedDates.length === 1 ? "that day" : "those days"}. Direct and
          swap requests addressed to you are still shown below.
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

                // Grouped Multi-Period Leave Alert Card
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
                          {isExpanded ? "collapse" : "expand"} and claim
                          individual slots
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
        ) : feedState.acceptedRequests.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">
            No upcoming accepted substitutions yet.
          </div>
        ) : (
          <div className="space-y-3">
            {feedState.acceptedRequests.map((req) => {
              const isCovering = req.substitute_id === userId;
              const otherUser = feedState.userMap.get(
                isCovering ? req.requester_id : req.substitute_id
              );
              const tt = feedState.timetableMap.get(req.timetable_id);
              const cutoff = checkTwoHourCutoff(req.date, req.start_period);
              const isLocked = cutoff.isEmergency;
              const isBusy = busyId === req.id;

              return (
                <div
                  key={req.id}
                  className={`flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
                    isCovering
                      ? "border-emerald-200 bg-emerald-50/40"
                      : "border-amber-200 bg-amber-50/40"
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                          isCovering
                            ? "bg-emerald-200/80 text-emerald-900"
                            : "bg-amber-200/80 text-amber-900"
                        }`}
                      >
                        {isCovering ? "Covering" : "Given Away"}
                      </span>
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
