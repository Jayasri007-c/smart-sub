import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { hasServiceRoleKey, supabaseAdmin } from "@/lib/supabaseAdmin";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Returns the authenticated student's section timetable and accepted
 * substitutions with safe display-only metadata:
 * - faculty_name (original assigned teacher's name only; no email/credits)
 * - substitute_name (substitute teacher's name only)
 * - swap_subject (subject from swap_timetable_id when mode === 'swap')
 *
 * Uses supabaseAdmin after verifying the caller's JWT and role so strict RLS
 * on public.users / other sections' timetables never hides teacher names or
 * mutual-swap subjects on /student.
 */
export async function GET(request) {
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

    const dbClient = hasServiceRoleKey ? supabaseAdmin : authedSupabase;

    const { data: student, error: studentError } = await dbClient
      .from("users")
      .select("id, role, section")
      .eq("email", authUser.email.toLowerCase())
      .maybeSingle();

    if (studentError) {
      return NextResponse.json(
        { ok: false, error: studentError.message },
        { status: 500 }
      );
    }

    if (!student) {
      return NextResponse.json(
        { ok: false, error: "Unauthorized: student profile not found." },
        { status: 401 }
      );
    }

    if (student.role !== "student") {
      return NextResponse.json(
        { ok: false, error: "Forbidden: student access only." },
        { status: 403 }
      );
    }

    const section = student.section || "";
    if (!section) {
      return NextResponse.json({
        ok: true,
        section: "",
        entries: [],
        substitutions: [],
      });
    }

    const { searchParams } = new URL(request.url);
    const startIso = searchParams.get("start")?.trim() || "";
    const endIso = searchParams.get("end")?.trim() || "";

    if (!DATE_REGEX.test(startIso) || !DATE_REGEX.test(endIso)) {
      return NextResponse.json(
        { ok: false, error: "Invalid start/end date params (YYYY-MM-DD)." },
        { status: 400 }
      );
    }

    // 1. Fetch section timetables
    const { data: rawEntries, error: ttError } = await dbClient
      .from("timetables")
      .select(
        "id, faculty_id, day_of_week, start_period, duration, block_id, subject, section, room"
      )
      .eq("section", section)
      .order("start_period", { ascending: true });

    if (ttError) {
      return NextResponse.json(
        { ok: false, error: ttError.message },
        { status: 500 }
      );
    }

    const sectionEntries = rawEntries || [];
    const timetableIds = sectionEntries.map((r) => r.id);

    // 2. Fetch ONLY accepted substitution_requests for this section's slots
    //    (never exposes pending_hod, pending, rejected, or escalated rows)
    let rawSubs = [];
    if (timetableIds.length > 0) {
      const { data: subData, error: subError } = await dbClient
        .from("substitution_requests")
        .select(
          "id, timetable_id, substitute_id, date, start_period, duration, mode, swap_timetable_id, handover_note, status"
        )
        .in("timetable_id", timetableIds)
        .eq("status", "accepted")
        .gte("date", startIso)
        .lte("date", endIso);

      if (subError) {
        return NextResponse.json(
          { ok: false, error: subError.message },
          { status: 500 }
        );
      }

      rawSubs = subData || [];
    }

    // 3. Resolve safe display names (faculty IDs only -> name only)
    const neededUserIds = [
      ...new Set(
        [
          ...sectionEntries.map((r) => r.faculty_id),
          ...rawSubs.map((s) => s.substitute_id),
        ].filter(Boolean)
      ),
    ];

    const neededSwapTtIds = [
      ...new Set(
        rawSubs
          .filter((s) => s.mode === "swap" && s.swap_timetable_id)
          .map((s) => s.swap_timetable_id)
      ),
    ];

    const [namesRes, swapTtRes] = await Promise.all([
      neededUserIds.length > 0
        ? dbClient.from("users").select("id, name").in("id", neededUserIds)
        : Promise.resolve({ data: [], error: null }),
      neededSwapTtIds.length > 0
        ? dbClient
            .from("timetables")
            .select("id, subject")
            .in("id", neededSwapTtIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (namesRes.error || swapTtRes.error) {
      return NextResponse.json(
        {
          ok: false,
          error: namesRes.error?.message || swapTtRes.error?.message,
        },
        { status: 500 }
      );
    }

    const nameMap = new Map((namesRes.data || []).map((u) => [u.id, u.name]));
    const swapSubjectMap = new Map(
      (swapTtRes.data || []).map((t) => [t.id, t.subject])
    );

    const entries = sectionEntries.map((row) => ({
      ...row,
      faculty_name: nameMap.get(row.faculty_id) || "Assigned Faculty",
    }));

    const substitutions = rawSubs.map((sub) => ({
      ...sub,
      substitute_name: nameMap.get(sub.substitute_id) || "Substitute Faculty",
      swap_subject:
        sub.mode === "swap" && sub.swap_timetable_id
          ? swapSubjectMap.get(sub.swap_timetable_id) || null
          : null,
    }));

    return NextResponse.json({
      ok: true,
      section,
      entries,
      substitutions,
    });
  } catch {
    return NextResponse.json(
      { ok: false, error: "Unexpected error while loading student schedule." },
      { status: 500 }
    );
  }
}
