"use client";

import { useCallback, useEffect, useState } from "react";
import Navbar from "@/components/Navbar";
import TimetableGrid from "@/components/TimetableGrid";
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
  const day = d.getDay(); // 0=Sun, 1=Mon...6=Sat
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

export default function StudentDashboardPage() {
  const { user, loading: authLoading } = useVerifiedSession("student");

  const [weekOffset, setWeekOffset] = useState(0);
  const [weekInfo, setWeekInfo] = useState(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setWeekInfo(buildWeekInfo(weekOffset));
    }, 0);
    return () => clearTimeout(timer);
  }, [weekOffset]);

  const [dataState, setDataState] = useState({
    loading: true,
    section: "",
    entries: [],
    substitutions: [],
    dbError: "",
    realtimeStatus: "connecting",
  });

  const loadSchedule = useCallback(
    async ({ silent = false } = {}) => {
      if (!user || user.role !== "student" || !weekInfo) return;

      if (!silent) {
        setDataState((prev) => ({ ...prev, loading: true, dbError: "" }));
      }

      try {
        // 1. Fetch latest student section from Supabase users
        const { data: studentRow, error: studentError } = await supabase
          .from("users")
          .select("id, section")
          .eq("id", user.id)
          .maybeSingle();

        const section = studentRow?.section || user.section || "";

        if (studentError) {
          setDataState((prev) => ({
            ...prev,
            loading: false,
            section,
            dbError: studentError.message,
          }));
          return;
        }

        if (!section) {
          setDataState((prev) => ({
            ...prev,
            loading: false,
            section: "",
            entries: [],
            substitutions: [],
            dbError: "No section is assigned to your student record yet.",
          }));
          return;
        }

        // 2. Fetch timetables for this section + user names map for faculty/substitute display
        const [timetablesRes, usersRes] = await Promise.all([
          supabase
            .from("timetables")
            .select(
              "id, faculty_id, day_of_week, start_period, duration, block_id, subject, section, room"
            )
            .eq("section", section)
            .order("start_period", { ascending: true }),
          supabase.from("users").select("id, name"),
        ]);

        if (timetablesRes.error) {
          setDataState((prev) => ({
            ...prev,
            loading: false,
            section,
            dbError: timetablesRes.error.message,
          }));
          return;
        }

        const userNameMap = new Map(
          (usersRes.data || []).map((u) => [u.id, u.name])
        );

        const rawEntries = timetablesRes.data || [];
        const entries = rawEntries.map((row) => ({
          ...row,
          faculty_name: userNameMap.get(row.faculty_id) || "Assigned Faculty",
        }));

        // 3. Fetch accepted substitution requests for this section's timetable IDs in the selected week
        let substitutions = [];
        let subError = "";

        if (rawEntries.length > 0) {
          const timetableIds = rawEntries.map((r) => r.id);
          const { data: subData, error: fetchSubError } = await supabase
            .from("substitution_requests")
            .select(
              "id, timetable_id, substitute_id, date, start_period, duration, handover_note, status"
            )
            .in("timetable_id", timetableIds)
            .eq("status", "accepted")
            .gte("date", weekInfo.startIso)
            .lte("date", weekInfo.endIso);

          if (fetchSubError) {
            subError = fetchSubError.message;
          } else {
            substitutions = (subData || []).map((sub) => ({
              ...sub,
              substitute_name:
                userNameMap.get(sub.substitute_id) || "Substitute Faculty",
            }));
          }
        }

        setDataState((prev) => ({
          ...prev,
          loading: false,
          section,
          entries,
          substitutions,
          dbError: subError,
        }));
      } catch {
        setDataState((prev) => ({
          ...prev,
          loading: false,
          section: user.section || "",
          dbError:
            "Unable to connect to Supabase. Verify NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in .env.local.",
        }));
      }
    },
    [user, weekInfo]
  );

  useEffect(() => {
    if (!user || user.role !== "student" || !weekInfo) return;

    const timer = setTimeout(() => {
      loadSchedule();
    }, 0);

    return () => clearTimeout(timer);
  }, [user, weekInfo, loadSchedule]);

  // Subscribe to Supabase Realtime updates on substitution_requests and timetables
  useEffect(() => {
    if (!user || user.role !== "student") return;

    const channel = supabase
      .channel(`student-live-${user.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "substitution_requests" },
        () => {
          loadSchedule({ silent: true });
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "timetables" },
        () => {
          loadSchedule({ silent: true });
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
  }, [user, loadSchedule]);

  const activeSubCount = dataState.substitutions.length;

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

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        {/* Heading */}
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold tracking-wider text-amber-600 uppercase">
              Student Timetable
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
              {user?.role === "student" ? `${user.name}'s Schedule` : "Schedule"}
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Read-only weekly timetable with live substitution updates.
            </p>
          </div>

          <div className="flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 shadow-xs">
            <span
              className={`h-2 w-2 rounded-full ${
                dataState.realtimeStatus === "live"
                  ? "bg-emerald-500"
                  : "bg-amber-400"
              }`}
            />
            {dataState.realtimeStatus === "live"
              ? "Live updates active"
              : "Connecting live updates..."}
          </div>
        </div>

        {/* Info bar: Section, Week indicator, and Legend */}
        <section className="mb-5 flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-4">
            <div className="rounded-xl bg-slate-50 px-3.5 py-2 ring-1 ring-slate-200/80">
              <div className="text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
                Section
              </div>
              <div className="text-sm font-semibold text-slate-900">
                {dataState.section || user?.section || "—"}
              </div>
            </div>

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
          </div>

          {/* Legend */}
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
          </div>
        </section>

        {dataState.dbError && (
          <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <strong className="font-semibold">Supabase notice:</strong>{" "}
            {dataState.dbError}
          </div>
        )}

        {/* Timetable */}
        {dataState.loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500 shadow-sm">
            Loading section timetable...
          </div>
        ) : dataState.entries.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center text-sm text-slate-500">
            No classes found for{" "}
            <strong className="text-slate-700">
              {dataState.section || "your section"}
            </strong>
            .
          </div>
        ) : (
          <>
            <TimetableGrid
              entries={dataState.entries}
              substitutions={dataState.substitutions}
              viewMode="student"
              weekDates={weekInfo?.dayDateLabels || null}
            />
            <p className="mt-3 text-xs text-slate-500">
              {activeSubCount === 0
                ? "No accepted substitutions for this week."
                : `${activeSubCount} accepted substitution${
                    activeSubCount === 1 ? "" : "s"
                  } reflected above.`}
            </p>
          </>
        )}
      </main>
    </div>
  );
}
