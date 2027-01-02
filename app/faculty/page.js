"use client";

import { useCallback, useEffect, useState } from "react";
import Navbar from "@/components/Navbar";
import TimetableGrid from "@/components/TimetableGrid";
import AvailabilityManager from "@/components/AvailabilityManager";
import RequestModal from "@/components/RequestModal";
import LeaveModal from "@/components/LeaveModal";
import NotificationFeed from "@/components/NotificationFeed";
import { supabase } from "@/lib/supabaseClient";
import { useVerifiedSession } from "@/lib/auth";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

function toLocalISODate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getMondayOfWeek(baseDate, weekOffset = 0) {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
  const day = d.getDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diffToMonday + weekOffset * 7);
  return d;
}

function buildWeekInfo(weekOffset) {
  const monday = getMondayOfWeek(new Date(), weekOffset);
  const friday = new Date(monday);
  friday.setDate(monday.getDate() + 4);

  const dayDateLabels = {};
  const dayIsoDates = {};
  WEEKDAYS.forEach((dayName, idx) => {
    const dayDate = new Date(monday);
    dayDate.setDate(monday.getDate() + idx);
    dayIsoDates[dayName] = toLocalISODate(dayDate);
    dayDateLabels[dayName] = dayDate.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });
  });

  const label = `${monday.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  })} – ${friday.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  })}`;

  return {
    startIso: toLocalISODate(monday),
    endIso: toLocalISODate(friday),
    label,
    dayDateLabels,
    dayIsoDates,
  };
}

function getWeekdayNameFromIso(dateStr) {
  const parts = String(dateStr).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  return date.toLocaleDateString("en-US", { weekday: "long" });
}

function formatCreditBadge(balance) {
  const value = Number(balance ?? 0);
  if (value > 0) {
    return {
      text: `+${value}`,
      classes: "border-emerald-200 bg-emerald-50 text-emerald-800",
    };
  }
  if (value < 0) {
    return {
      text: String(value),
      classes: "border-rose-200 bg-rose-50 text-rose-800",
    };
  }
  return {
    text: "0",
    classes: "border-slate-200 bg-slate-100 text-slate-700",
  };
}

export default function FacultyDashboardPage() {
  const { user, loading: authLoading } = useVerifiedSession("faculty");

  const [weekOffset, setWeekOffset] = useState(0);
  const [weekInfo, setWeekInfo] = useState(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setWeekInfo(buildWeekInfo(weekOffset));
    }, 0);
    return () => clearTimeout(timer);
  }, [weekOffset]);

  const [modalSlot, setModalSlot] = useState(null);
  const [leaveModalOpen, setLeaveModalOpen] = useState(false);
  const [toast, setToast] = useState(null);

  const [dataState, setDataState] = useState({
    loading: true,
    department: "",
    creditBalance: 0,
    entries: [],
    givenAwaySubs: [],
    coveringCount: 0,
    dbError: "",
    realtimeStatus: "connecting",
  });

  const loadDashboard = useCallback(
    async ({ silent = false } = {}) => {
      if (!user || user.role !== "faculty" || !weekInfo) return;

      if (!silent) {
        setDataState((prev) => ({ ...prev, loading: true, dbError: "" }));
      }

      try {
        // Fetch live user profile (credit_balance, department), own timetable, and users map in parallel
        const [profileRes, ownTtRes, usersRes, coveringSubsRes] =
          await Promise.all([
            supabase
              .from("users")
              .select("id, department, credit_balance")
              .eq("id", user.id)
              .maybeSingle(),
            supabase
              .from("timetables")
              .select(
                "id, faculty_id, day_of_week, start_period, duration, block_id, subject, section, room"
              )
              .eq("faculty_id", user.id)
              .order("start_period", { ascending: true }),
            supabase.from("users").select("id, name"),
            supabase
              .from("substitution_requests")
              .select(
                "id, timetable_id, requester_id, substitute_id, date, start_period, duration, handover_note, status"
              )
              .eq("substitute_id", user.id)
              .eq("status", "accepted")
              .gte("date", weekInfo.startIso)
              .lte("date", weekInfo.endIso),
          ]);

        if (profileRes.error || ownTtRes.error) {
          setDataState((prev) => ({
            ...prev,
            loading: false,
            department: user.department || "",
            creditBalance: user.credit_balance ?? 0,
            dbError: profileRes.error?.message || ownTtRes.error?.message || "",
          }));
          return;
        }

        const userNameMap = new Map(
          (usersRes.data || []).map((u) => [u.id, u.name])
        );

        const ownRows = ownTtRes.data || [];
        const ownEntries = ownRows.map((row) => ({
          ...row,
          faculty_name: userNameMap.get(row.faculty_id) || user.name,
        }));

        // Fetch accepted substitutions for classes THIS faculty gave away this week
        let givenAwaySubs = [];
        let subError = coveringSubsRes.error?.message || "";

        if (ownRows.length > 0) {
          const ownIds = ownRows.map((r) => r.id);
          const { data: givenData, error: givenErr } = await supabase
            .from("substitution_requests")
            .select(
              "id, timetable_id, requester_id, substitute_id, date, start_period, duration, handover_note, status"
            )
            .in("timetable_id", ownIds)
            .eq("status", "accepted")
            .gte("date", weekInfo.startIso)
            .lte("date", weekInfo.endIso);

          if (givenErr) {
            subError = givenErr.message;
          } else {
            givenAwaySubs = (givenData || []).map((sub) => ({
              ...sub,
              substitute_name:
                userNameMap.get(sub.substitute_id) || "Substitute Faculty",
            }));
          }
        }

        // Fetch timetable metadata for classes THIS faculty is covering as a substitute
        const coveringRows = coveringSubsRes.data || [];
        const coveringEntries = [];

        if (coveringRows.length > 0) {
          const coverTtIds = [
            ...new Set(coveringRows.map((s) => s.timetable_id).filter(Boolean)),
          ];

          if (coverTtIds.length > 0) {
            const { data: coverTts, error: coverTtErr } = await supabase
              .from("timetables")
              .select(
                "id, faculty_id, day_of_week, start_period, duration, block_id, subject, section, room"
              )
              .in("id", coverTtIds);

            if (coverTtErr) {
              subError = subError || coverTtErr.message;
            } else {
              const ttMap = new Map((coverTts || []).map((t) => [t.id, t]));
              for (const sub of coveringRows) {
                const orig = ttMap.get(sub.timetable_id);
                if (!orig) continue;
                const origDay =
                  getWeekdayNameFromIso(sub.date) || orig.day_of_week;
                const requesterName =
                  userNameMap.get(sub.requester_id || orig.faculty_id) ||
                  "Faculty";

                coveringEntries.push({
                  ...orig,
                  id: `covering-${sub.id}`,
                  source_timetable_id: orig.id,
                  day_of_week: origDay,
                  start_period: sub.start_period ?? orig.start_period,
                  duration: sub.duration ?? orig.duration ?? 1,
                  faculty_name: requesterName,
                  is_covering: true,
                  covering_for: requesterName,
                  substitution: {
                    ...sub,
                    substitute_name: user.name,
                  },
                });
              }
            }
          }
        }

        setDataState((prev) => ({
          ...prev,
          loading: false,
          department: profileRes.data?.department || user.department || "",
          creditBalance:
            profileRes.data?.credit_balance ?? user.credit_balance ?? 0,
          entries: [...ownEntries, ...coveringEntries],
          givenAwaySubs,
          coveringCount: coveringEntries.length,
          dbError: subError,
        }));
      } catch {
        setDataState((prev) => ({
          ...prev,
          loading: false,
          department: user.department || "",
          creditBalance: user.credit_balance ?? 0,
          dbError:
            "Unable to connect to Supabase. Verify NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in .env.local.",
        }));
      }
    },
    [user, weekInfo]
  );

  useEffect(() => {
    if (!user || user.role !== "faculty" || !weekInfo) return;

    const timer = setTimeout(() => {
      loadDashboard();
    }, 0);

    return () => clearTimeout(timer);
  }, [user, weekInfo, loadDashboard]);

  // Realtime sync on substitution_requests and timetables
  useEffect(() => {
    if (!user || user.role !== "faculty") return;

    const channel = supabase
      .channel(`faculty-live-${user.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "substitution_requests" },
        () => {
          loadDashboard({ silent: true });
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "timetables" },
        () => {
          loadDashboard({ silent: true });
        }
      )
      .subscribe((status) => {
        setDataState((prev) => ({
          ...prev,
          realtimeStatus: status === "SUBSCRIBED" ? "live" : status.toLowerCase(),
        }));
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user, loadDashboard]);

  function handleSelectPeriod(slot) {
    // Do not open the request modal for classes this faculty member is covering
    if (slot.is_covering) {
      setToast({
        type: "info",
        message: `You are covering ${slot.subject} for ${slot.covering_for || "a colleague"}.`,
      });
      return;
    }

    const isoDate = weekInfo?.dayIsoDates?.[slot.day_of_week];
    if (!isoDate) return;
    setToast(null);
    setModalSlot({
      ...slot,
      date: isoDate,
    });
  }

  function handleRequestSuccess(message) {
    setModalSlot(null);
    setToast({ type: "success", message });
    loadDashboard({ silent: true });
  }

  function handleLeaveSuccess(message) {
    setLeaveModalOpen(false);
    setToast({ type: "success", message });
    loadDashboard({ silent: true });
  }

  function handleManageAvailability() {
    const el = document.getElementById("availability-section");
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  const creditBadge = formatCreditBadge(dataState.creditBalance);

  if (authLoading || !user) {
    return (
      <div className="min-h-screen bg-slate-50">
        <Navbar />
        <main className="mx-auto max-w-6xl px-4 py-12 text-center text-sm text-slate-500">
          Verifying session...
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <Navbar />

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        {/* Top Status Bar */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs font-semibold tracking-wider text-emerald-600 uppercase">
                  Faculty Portal &bull; {dataState.department || user?.department || "CSE"}
                </p>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      dataState.realtimeStatus === "live"
                        ? "bg-emerald-500"
                        : "bg-amber-400"
                    }`}
                  />
                  {dataState.realtimeStatus === "live" ? "Live" : "Connecting"}
                </span>
              </div>
              <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
                Welcome, {user?.role === "faculty" ? user.name : "Faculty"}
              </h1>
              <p className="mt-1 text-sm text-slate-600">
                Click any class on your timetable to select it for substitution
                or swap requests.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {/* Live Credit Balance Badge */}
              <div
                className={`flex items-center gap-2 rounded-xl border px-3.5 py-2 ${creditBadge.classes}`}
              >
                <span className="text-xs font-medium uppercase tracking-wider opacity-80">
                  Credit Balance
                </span>
                <span className="text-lg font-bold">{creditBadge.text}</span>
              </div>

              <button
                type="button"
                onClick={handleManageAvailability}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 cursor-pointer"
              >
                Manage Availability
              </button>

              <button
                type="button"
                onClick={() => {
                  setToast(null);
                  setLeaveModalOpen(true);
                }}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 cursor-pointer"
              >
                Apply for Leave
              </button>
            </div>
          </div>
        </section>

        {/* Feedback Toast / Banner */}
        {toast && (
          <div
            role="status"
            className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm shadow-xs ${
              toast.type === "success"
                ? "border-emerald-300 bg-emerald-50 text-emerald-950"
                : "border-indigo-200 bg-indigo-50 text-indigo-950"
            }`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold text-white ${
                  toast.type === "success" ? "bg-emerald-600" : "bg-indigo-600"
                }`}
              >
                {toast.type === "success" ? "Sent" : "Info"}
              </span>
              <span className="font-medium">{toast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="rounded-md px-2 py-1 text-xs font-semibold opacity-80 transition hover:opacity-100 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Live Notification & Coverage Feed */}
        {user?.role === "faculty" && (
          <NotificationFeed
            currentUser={user}
            onChange={() => loadDashboard({ silent: true })}
          />
        )}

        {/* Week Selector & Legend */}
        <section className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 ring-1 ring-slate-200/80">
              <button
                type="button"
                onClick={() => setWeekOffset((w) => w - 1)}
                className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-100 cursor-pointer"
                aria-label="Previous week"
              >
                &larr;
              </button>
              <div className="min-w-[170px] text-center">
                <div className="text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
                  {weekOffset === 0
                    ? "This Week"
                    : weekOffset === 1
                      ? "Next Week"
                      : weekOffset === -1
                        ? "Last Week"
                        : "Selected Week"}
                </div>
                <div className="text-sm font-semibold text-slate-900">
                  {weekInfo ? weekInfo.label : "Loading week..."}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setWeekOffset((w) => w + 1)}
                className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-100 cursor-pointer"
                aria-label="Next week"
              >
                &rarr;
              </button>
              {weekOffset !== 0 && (
                <button
                  type="button"
                  onClick={() => setWeekOffset(0)}
                  className="ml-1 rounded-md px-2 py-1 text-xs font-medium text-indigo-600 transition hover:bg-indigo-50 cursor-pointer"
                >
                  Today
                </button>
              )}
            </div>

            <div className="flex items-center gap-3 text-xs text-slate-600">
              <span>
                Covering:{" "}
                <strong className="text-emerald-700">
                  {dataState.coveringCount}
                </strong>
              </span>
              <span>
                Given Away:{" "}
                <strong className="text-amber-700">
                  {dataState.givenAwaySubs.length}
                </strong>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs font-medium text-slate-600">
            <div className="flex items-center gap-1.5">
              <span className="h-3.5 w-3.5 rounded border border-slate-300 bg-slate-100" />
              <span>Regular Class</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-3.5 w-3.5 rounded border border-indigo-300 bg-indigo-100" />
              <span>Lab Block</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-3.5 w-3.5 rounded border border-amber-400 bg-amber-100" />
              <span>Substituted</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-3.5 w-3.5 rounded border border-emerald-400 bg-emerald-100" />
              <span>Covering</span>
            </div>
          </div>
        </section>

        {dataState.dbError && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <strong className="font-semibold">Supabase notice:</strong>{" "}
            {dataState.dbError}
          </div>
        )}

        {/* Weekly Timetable Grid */}
        {dataState.loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500 shadow-sm">
            Loading your timetable...
          </div>
        ) : (
          <TimetableGrid
            entries={dataState.entries}
            substitutions={dataState.givenAwaySubs}
            viewMode="faculty"
            onSelectPeriod={handleSelectPeriod}
            weekDates={weekInfo?.dayDateLabels || null}
          />
        )}

        {/* Availability Toggle & Block-Out Calendar */}
        {user?.role === "faculty" && (
          <AvailabilityManager facultyId={user.id} />
        )}
      </main>

      {/* Request Substitution Modal */}
      {modalSlot && user?.role === "faculty" && (
        <RequestModal
          key={`${modalSlot.id}-${modalSlot.date}`}
          slot={modalSlot}
          requesterId={user.id}
          onClose={() => setModalSlot(null)}
          onSuccess={handleRequestSuccess}
        />
      )}

      {/* Apply for Leave Modal */}
      {leaveModalOpen && user?.role === "faculty" && (
        <LeaveModal
          facultyId={user.id}
          onClose={() => setLeaveModalOpen(false)}
          onSuccess={handleLeaveSuccess}
        />
      )}
    </div>
  );
}
