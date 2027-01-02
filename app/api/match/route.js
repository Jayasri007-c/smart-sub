import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { hasServiceRoleKey, supabaseAdmin } from "@/lib/supabaseAdmin";
import { rankEligibleFaculty } from "@/lib/scoring";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function parseValidDate(dateStr) {
  if (!DATE_REGEX.test(dateStr)) return null;
  const [year, month, day] = dateStr.split("-").map(Number);
  const parsed = new Date(year, month - 1, day);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null;
  }
  return parsed;
}

function parsePositiveInt(rawValue, label, min, max) {
  if (rawValue === null || rawValue === "") return { value: null, error: null };
  if (!/^\d+$/.test(rawValue)) {
    return { value: null, error: `${label} must be a valid integer.` };
  }
  const num = Number(rawValue);
  if (num < min || num > max) {
    return {
      value: null,
      error: `${label} must be between ${min} and ${max}.`,
    };
  }
  return { value: num, error: null };
}

export async function GET(request) {
  // 1. Require valid Supabase Auth Bearer token
  const authHeader = request.headers.get("authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized: missing bearer token." },
      { status: 401 }
    );
  }

  const accessToken = authHeader.slice("Bearer ".length).trim();
  if (!accessToken) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized: empty bearer token." },
      { status: 401 }
    );
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  const authedSupabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });

  try {
    const {
      data: { user: authUser },
      error: authError,
    } = await authedSupabase.auth.getUser(accessToken);

    if (authError || !authUser?.email) {
      return NextResponse.json(
        { ok: false, error: "Unauthorized: invalid or expired session." },
        { status: 401 }
      );
    }

    // 2. Verify caller exists in public.users with role faculty or hod
    const { data: caller, error: callerError } = await authedSupabase
      .from("users")
      .select("id, role, department")
      .eq("email", authUser.email.toLowerCase())
      .maybeSingle();

    if (callerError) {
      return NextResponse.json(
        { ok: false, error: callerError.message },
        { status: 500 }
      );
    }

    if (!caller) {
      return NextResponse.json(
        { ok: false, error: "Unauthorized: user profile not found." },
        { status: 401 }
      );
    }

    if (caller.role !== "faculty" && caller.role !== "hod") {
      return NextResponse.json(
        {
          ok: false,
          error: "Forbidden: only faculty and HOD accounts can access matching.",
        },
        { status: 403 }
      );
    }

    // 3. Validate query params
    const { searchParams } = new URL(request.url);
    const timetableId = searchParams.get("timetable_id")?.trim() || "";
    const dateStr = searchParams.get("date")?.trim() || "";
    const rawStartPeriod = searchParams.get("start_period");
    const rawDuration = searchParams.get("duration");

    if (!timetableId) {
      return NextResponse.json(
        { ok: false, error: "Missing required query param: timetable_id" },
        { status: 400 }
      );
    }
    if (!UUID_REGEX.test(timetableId)) {
      return NextResponse.json(
        { ok: false, error: "Invalid timetable_id UUID format." },
        { status: 400 }
      );
    }
    if (!dateStr) {
      return NextResponse.json(
        { ok: false, error: "Missing required query param: date (YYYY-MM-DD)" },
        { status: 400 }
      );
    }

    const parsedDate = parseValidDate(dateStr);
    if (!parsedDate) {
      return NextResponse.json(
        {
          ok: false,
          error: "Invalid date. Expected real calendar date YYYY-MM-DD.",
        },
        { status: 400 }
      );
    }

    const startOverride = parsePositiveInt(
      rawStartPeriod,
      "start_period",
      1,
      8
    );
    if (startOverride.error) {
      return NextResponse.json(
        { ok: false, error: startOverride.error },
        { status: 400 }
      );
    }

    const durationOverride = parsePositiveInt(rawDuration, "duration", 1, 8);
    if (durationOverride.error) {
      return NextResponse.json(
        { ok: false, error: durationOverride.error },
        { status: 400 }
      );
    }

    const dayOfWeek = parsedDate.toLocaleDateString("en-US", {
      weekday: "long",
    });

    // 4. Use service-role admin client when configured; otherwise use the
    //    caller's verified JWT client (never fall back to unauthenticated anon).
    const dbClient = hasServiceRoleKey ? supabaseAdmin : authedSupabase;

    const { data: targetSlot, error: slotError } = await dbClient
      .from("timetables")
      .select(
        "id, faculty_id, day_of_week, start_period, duration, block_id, subject, section, room"
      )
      .eq("id", timetableId)
      .maybeSingle();

    if (slotError) {
      return NextResponse.json(
        { ok: false, error: slotError.message },
        { status: 500 }
      );
    }

    if (!targetSlot) {
      return NextResponse.json(
        { ok: false, error: "Timetable slot not found." },
        { status: 404 }
      );
    }

    const startPeriod =
      startOverride.value ?? Number(targetSlot.start_period);
    const duration =
      durationOverride.value ?? Math.max(1, Number(targetSlot.duration) || 1);

    if (startPeriod + duration - 1 > 8) {
      return NextResponse.json(
        {
          ok: false,
          error: "start_period + duration - 1 cannot exceed period 8.",
        },
        { status: 400 }
      );
    }

    // 5. Fetch all required scheduling data in parallel
    const [facultyRes, timetablesRes, leavesRes, unavailRes, acceptedSubsRes] =
      await Promise.all([
        dbClient
          .from("users")
          .select("id, name, email, role, department, subjects, credit_balance")
          .eq("role", "faculty"),
        dbClient
          .from("timetables")
          .select("id, faculty_id, day_of_week, start_period, duration")
          .eq("day_of_week", dayOfWeek),
        dbClient
          .from("leaves")
          .select("id, faculty_id, start_date, end_date, status")
          .lte("start_date", dateStr)
          .gte("end_date", dateStr)
          .in("status", ["approved", "pending"]),
        dbClient
          .from("unavailability")
          .select("id, faculty_id, date, period")
          .eq("date", dateStr),
        dbClient
          .from("substitution_requests")
          .select("id, substitute_id, date, start_period, duration, status")
          .eq("date", dateStr)
          .in("status", ["accepted", "pending_hod"]),
      ]);

    const firstError =
      facultyRes.error ||
      timetablesRes.error ||
      leavesRes.error ||
      unavailRes.error ||
      acceptedSubsRes.error;

    if (firstError) {
      return NextResponse.json(
        { ok: false, error: firstError.message },
        { status: 500 }
      );
    }

    const facultyList = facultyRes.data || [];
    const requester = facultyList.find((f) => f.id === targetSlot.faculty_id);
    const department = requester?.department || "";

    // 6. Rank eligible faculty
    const matches = rankEligibleFaculty({
      facultyList,
      timetables: timetablesRes.data || [],
      acceptedSubs: acceptedSubsRes.data || [],
      leaves: leavesRes.data || [],
      unavailability: unavailRes.data || [],
      requesterId: targetSlot.faculty_id,
      date: dateStr,
      dayOfWeek,
      startPeriod,
      duration,
      subject: targetSlot.subject,
      department,
    });

    return NextResponse.json({
      ok: true,
      slot: {
        timetable_id: targetSlot.id,
        requester_id: targetSlot.faculty_id,
        subject: targetSlot.subject,
        section: targetSlot.section,
        room: targetSlot.room,
        block_id: targetSlot.block_id,
        department,
        date: dateStr,
        day_of_week: dayOfWeek,
        start_period: startPeriod,
        duration,
      },
      matches,
      zeroMatches: matches.length === 0,
    });
  } catch {
    return NextResponse.json(
      { ok: false, error: "Unexpected error while computing faculty matches." },
      { status: 500 }
    );
  }
}
