import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const rawServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "";

export const hasServiceRoleKey =
  Boolean(rawServiceRoleKey) &&
  !rawServiceRoleKey.startsWith("replace-with-");

const supabaseKey = hasServiceRoleKey
  ? rawServiceRoleKey
  : process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/**
 * Server-only Supabase client for privileged API routes (/api/escalate, /api/match).
 * Uses SUPABASE_SERVICE_ROLE_KEY when configured to operate cleanly under strict RLS,
 * falling back to the anon key only if the service role key is missing.
 *
 * NEVER import this file in Client Components.
 */
export const supabaseAdmin = createClient(supabaseUrl, supabaseKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
});
