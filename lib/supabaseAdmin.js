import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/**
 * Server-only Supabase client for privileged API routes (/api/escalate, /api/match).
 * Uses SUPABASE_SERVICE_ROLE_KEY when set to operate cleanly under strict RLS,
 * falling back to the anon key only if the service role key is not configured.
 *
 * NEVER import this file in Client Components.
 */
export const supabaseAdmin = createClient(supabaseUrl, supabaseKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
});
