import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { checkTwoHourCutoff } from "@/lib/periodTimes";

const NINETY_MINUTES = 90;

async function runEscalation(request) {
  // Optional bearer-token auth when CRON_SECRET is configured
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const authHeader = request.headers.get("authorization");
    if (authHeader !== `Bearer ${secret}`) {
      return NextResponse.json(
        { ok: false, error: "Unauthorized" },
        { status: 401 }
      );
    }
  }

  const now = new Date();
  const checkedAt = now.toISOString();

  try {
    // Query all pending direct/swap requests whose dynamic expires_at has elapsed
    const { data: expiredRequests, error: queryError } = await supabaseAdmin
      .from("substitution_requests")
      .select(
        "id, requester_id, substitute_id, date, start_period, duration, mode, status, expires_at"
      )
      .eq("status", "pending")
      .in("mode", ["direct", "swap"])
      .not("expires_at", "is", null)
      .lte("expires_at", checkedAt);

    if (queryError) {
      return NextResponse.json(
        { ok: false, error: queryError.message },
        { status: 500 }
      );
    }

    const toBroadcastIds = [];
    const toEscalateIds = [];

    for (const req of expiredRequests || []) {
      const cutoff = checkTwoHourCutoff(req.date, req.start_period, now);
      const isPastNinetyMinWindow =
        cutoff.minutesUntilStart !== null &&
        cutoff.minutesUntilStart <= NINETY_MINUTES;

      if (
        req.mode === "swap" ||
        isPastNinetyMinWindow ||
        !req.substitute_id
      ) {
        // Swap timeouts or requests <= 90 min before class escalate straight to HOD
        toEscalateIds.push(req.id);
      } else {
        // Direct requests with > 90 min remaining drop into Open Broadcast Pool
        toBroadcastIds.push(req.id);
      }
    }

    // Apply updates in at most 2 batched queries (fast, well under 30s limit)
    const updatePromises = [];

    if (toBroadcastIds.length > 0) {
      updatePromises.push(
        supabaseAdmin
          .from("substitution_requests")
          .update({
            status: "pending",
            mode: "broadcast",
            substitute_id: null,
            expires_at: null,
          })
          .in("id", toBroadcastIds)
          .eq("status", "pending")
      );
    }

    if (toEscalateIds.length > 0) {
      updatePromises.push(
        supabaseAdmin
          .from("substitution_requests")
          .update({
            status: "escalated",
            expires_at: null,
          })
          .in("id", toEscalateIds)
          .eq("status", "pending")
      );
    }

    if (updatePromises.length > 0) {
      const results = await Promise.all(updatePromises);
      const updateErr = results.find((r) => r.error)?.error;
      if (updateErr) {
        return NextResponse.json(
          { ok: false, error: updateErr.message },
          { status: 500 }
        );
      }
    }

    const broadcastCount = toBroadcastIds.length;
    const escalatedCount = toEscalateIds.length;

    return NextResponse.json(
      {
        ok: true,
        checkedAt,
        broadcastCount,
        escalatedCount,
        totalProcessed: broadcastCount + escalatedCount,
      },
      { status: 200 }
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "Unexpected error during escalation sweep." },
      { status: 500 }
    );
  }
}

export async function GET(request) {
  return runEscalation(request);
}

export async function POST(request) {
  return runEscalation(request);
}
