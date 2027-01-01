-- ============================================================================
-- Automated Faculty Substitution & Smart Scheduling Engine (SVECW)
-- Atomic PostgreSQL ACID Transaction Functions (RPCs)
-- Matches ARCHITECTURE.md and supabase/schema.sql
-- ============================================================================

-- ============================================================================
-- 1. claim_substitution(p_request_id, p_substitute_id)
--    Atomically locks and claims a pending direct or broadcast request.
--    Updates credit_balance (+1 substitute, -1 requester) and writes 2 audit
--    rows to credit_ledger. Rolls back completely on any validation failure.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.claim_substitution(
  p_request_id UUID,
  p_substitute_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req substitution_requests%ROWTYPE;
  v_sub_role TEXT;
  v_day_of_week TEXT;
  v_end_period INT;
BEGIN
  -- Lock the target substitution request row to prevent double-claiming races
  SELECT *
  INTO v_req
  FROM substitution_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Substitution request % not found.', p_request_id;
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Request is no longer pending (current status: %).', v_req.status;
  END IF;

  IF v_req.requester_id = p_substitute_id THEN
    RAISE EXCEPTION 'You cannot claim your own substitution request.';
  END IF;

  IF v_req.mode = 'swap' THEN
    RAISE EXCEPTION 'Mutual swap requests must be accepted using accept_mutual_swap.';
  END IF;

  IF v_req.mode = 'direct' AND v_req.substitute_id IS DISTINCT FROM p_substitute_id THEN
    RAISE EXCEPTION 'This direct request is assigned to another faculty member.';
  END IF;

  -- Lock both user rows in deterministic UUID order to prevent deadlocks
  PERFORM id
  FROM users
  WHERE id IN (v_req.requester_id, p_substitute_id)
  ORDER BY id
  FOR UPDATE;

  SELECT role
  INTO v_sub_role
  FROM users
  WHERE id = p_substitute_id;

  IF v_sub_role IS DISTINCT FROM 'faculty' THEN
    RAISE EXCEPTION 'Only faculty members can claim substitution requests.';
  END IF;

  v_day_of_week := trim(to_char(v_req.date, 'FMDay'));
  v_end_period := v_req.start_period + GREATEST(v_req.duration, 1) - 1;

  -- Re-verify substitute is not on approved/pending leave on this date
  IF EXISTS (
    SELECT 1
    FROM leaves l
    WHERE l.faculty_id = p_substitute_id
      AND l.status IN ('approved', 'pending')
      AND l.start_date <= v_req.date
      AND v_req.date <= l.end_date
  ) THEN
    RAISE EXCEPTION 'Substitute is on leave on %.', v_req.date;
  END IF;

  -- Re-verify substitute is not marked unavailable for any overlapping period
  IF EXISTS (
    SELECT 1
    FROM unavailability u
    WHERE u.faculty_id = p_substitute_id
      AND u.date = v_req.date
      AND u.period BETWEEN v_req.start_period AND v_end_period
  ) THEN
    RAISE EXCEPTION 'Substitute is marked unavailable during P%–P% on %.',
      v_req.start_period, v_end_period, v_req.date;
  END IF;

  -- Re-verify substitute has no timetable conflict on this weekday/period range
  IF EXISTS (
    SELECT 1
    FROM timetables t
    WHERE t.faculty_id = p_substitute_id
      AND t.day_of_week = v_day_of_week
      AND t.start_period <= v_end_period
      AND (t.start_period + GREATEST(t.duration, 1) - 1) >= v_req.start_period
  ) THEN
    RAISE EXCEPTION 'Substitute already has a scheduled class during P%–P% on %.',
      v_req.start_period, v_end_period, v_day_of_week;
  END IF;

  -- Re-verify substitute is not already covering another accepted substitution
  IF EXISTS (
    SELECT 1
    FROM substitution_requests s
    WHERE s.id <> p_request_id
      AND s.substitute_id = p_substitute_id
      AND s.date = v_req.date
      AND s.status = 'accepted'
      AND s.start_period <= v_end_period
      AND (s.start_period + GREATEST(s.duration, 1) - 1) >= v_req.start_period
  ) THEN
    RAISE EXCEPTION 'Substitute is already covering another class during P%–P% on %.',
      v_req.start_period, v_end_period, v_req.date;
  END IF;

  -- Claim the request
  UPDATE substitution_requests
  SET status = 'accepted',
      substitute_id = p_substitute_id
  WHERE id = p_request_id;

  -- Atomically adjust credit balances (+1 substitute, -1 requester)
  UPDATE users
  SET credit_balance = credit_balance + 1
  WHERE id = p_substitute_id;

  UPDATE users
  SET credit_balance = credit_balance - 1
  WHERE id = v_req.requester_id;

  -- Write 2 audit entries to credit_ledger
  INSERT INTO credit_ledger (faculty_id, change, reason, request_id)
  VALUES
    (p_substitute_id, 1, 'Covered substitution request', p_request_id),
    (v_req.requester_id, -1, 'Requested substitution coverage', p_request_id);

  RETURN jsonb_build_object(
    'ok', true,
    'request_id', p_request_id,
    'status', 'accepted'
  );
END;
$$;

-- ============================================================================
-- 2. accept_mutual_swap(p_request_id, p_substitute_id)
--    Atomically locks and accepts a pending mutual swap request.
--    Re-verifies BOTH slots are still free. Credits stay neutral (+1/-1 cancel).
-- ============================================================================
CREATE OR REPLACE FUNCTION public.accept_mutual_swap(
  p_request_id UUID,
  p_substitute_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req substitution_requests%ROWTYPE;
  v_swap_tt timetables%ROWTYPE;
  v_day_of_week TEXT;
  v_end_period INT;
  v_swap_end_period INT;
  v_swap_date DATE;
BEGIN
  -- Lock the substitution request row
  SELECT *
  INTO v_req
  FROM substitution_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Substitution request % not found.', p_request_id;
  END IF;

  IF v_req.mode <> 'swap' THEN
    RAISE EXCEPTION 'Request % is not a mutual swap (mode: %).', p_request_id, v_req.mode;
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Swap request is no longer pending (current status: %).', v_req.status;
  END IF;

  IF v_req.substitute_id IS DISTINCT FROM p_substitute_id THEN
    RAISE EXCEPTION 'This mutual swap request is not addressed to you.';
  END IF;

  IF v_req.swap_timetable_id IS NULL THEN
    RAISE EXCEPTION 'Swap request is missing swap_timetable_id.';
  END IF;

  -- Verify the offered swap class exists and belongs to the substitute
  SELECT *
  INTO v_swap_tt
  FROM timetables
  WHERE id = v_req.swap_timetable_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Swap timetable slot % not found.', v_req.swap_timetable_id;
  END IF;

  IF v_swap_tt.faculty_id <> p_substitute_id THEN
    RAISE EXCEPTION 'The swap timetable slot does not belong to the substitute faculty.';
  END IF;

  v_day_of_week := trim(to_char(v_req.date, 'FMDay'));
  v_end_period := v_req.start_period + GREATEST(v_req.duration, 1) - 1;
  v_swap_end_period := v_swap_tt.start_period + GREATEST(v_swap_tt.duration, 1) - 1;

  -- Determine the upcoming calendar date matching the swap slot's day_of_week
  SELECT d::date
  INTO v_swap_date
  FROM generate_series(CURRENT_DATE, CURRENT_DATE + 6, INTERVAL '1 day') AS d
  WHERE trim(to_char(d, 'FMDay')) = v_swap_tt.day_of_week
  ORDER BY d
  LIMIT 1;

  -- 1. Re-verify requester's original slot is not already accepted/claimed on v_req.date
  IF v_req.timetable_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM substitution_requests s
    WHERE s.id <> p_request_id
      AND s.timetable_id = v_req.timetable_id
      AND s.date = v_req.date
      AND s.status = 'accepted'
      AND s.start_period <= v_end_period
      AND (s.start_period + GREATEST(s.duration, 1) - 1) >= v_req.start_period
  ) THEN
    RAISE EXCEPTION 'The requested class slot is already substituted on %.', v_req.date;
  END IF;

  -- 2. Re-verify substitute has no timetable conflict for the requester's slot
  IF EXISTS (
    SELECT 1
    FROM timetables t
    WHERE t.faculty_id = p_substitute_id
      AND t.id <> v_req.swap_timetable_id
      AND t.day_of_week = v_day_of_week
      AND t.start_period <= v_end_period
      AND (t.start_period + GREATEST(t.duration, 1) - 1) >= v_req.start_period
  ) THEN
    RAISE EXCEPTION 'Substitute already has a class during P%–P% on %.',
      v_req.start_period, v_end_period, v_day_of_week;
  END IF;

  -- 3. Re-verify the colleague's swap slot has no conflicting accepted substitution
  IF v_swap_date IS NOT NULL AND EXISTS (
    SELECT 1
    FROM substitution_requests s
    WHERE s.id <> p_request_id
      AND s.timetable_id = v_req.swap_timetable_id
      AND s.date = v_swap_date
      AND s.status = 'accepted'
      AND s.start_period <= v_swap_end_period
      AND (s.start_period + GREATEST(s.duration, 1) - 1) >= v_swap_tt.start_period
  ) THEN
    RAISE EXCEPTION 'The offered swap slot is already substituted on %.', v_swap_date;
  END IF;

  -- 4. Re-verify substitute is not already covering another accepted sub during Slot 1
  IF EXISTS (
    SELECT 1
    FROM substitution_requests s
    WHERE s.id <> p_request_id
      AND s.substitute_id = p_substitute_id
      AND s.date = v_req.date
      AND s.status = 'accepted'
      AND s.start_period <= v_end_period
      AND (s.start_period + GREATEST(s.duration, 1) - 1) >= v_req.start_period
  ) THEN
    RAISE EXCEPTION 'Substitute is already covering another class during P%–P% on %.',
      v_req.start_period, v_end_period, v_req.date;
  END IF;

  -- Accept the mutual swap
  UPDATE substitution_requests
  SET status = 'accepted'
  WHERE id = p_request_id;

  -- Credits stay neutral for mutual swaps (+1 and -1 cancel out).
  -- Intentionally skipping users.credit_balance updates and credit_ledger inserts.

  RETURN jsonb_build_object(
    'ok', true,
    'request_id', p_request_id,
    'status', 'accepted',
    'credits_changed', false
  );
END;
$$;

-- ============================================================================
-- 3. withdraw_substitution(p_request_id, p_actor_id)
--    Allows either the requester or substitute to withdraw an accepted request.
--    - Requester withdraws: sets status = 'cancelled', reverses credits (unless swap).
--    - Substitute backs out: clears substitute_id, resets mode = 'broadcast',
--      status = 'pending', expires_at = NULL so it re-enters the Open Broadcast
--      Pool, and reverses credits (unless swap).
-- ============================================================================
CREATE OR REPLACE FUNCTION public.withdraw_substitution(
  p_request_id UUID,
  p_actor_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req substitution_requests%ROWTYPE;
  v_is_swap BOOLEAN;
  v_prev_substitute_id UUID;
BEGIN
  -- Lock the substitution request row
  SELECT *
  INTO v_req
  FROM substitution_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Substitution request % not found.', p_request_id;
  END IF;

  IF v_req.status <> 'accepted' THEN
    RAISE EXCEPTION 'Only accepted substitutions can be withdrawn (current status: %).',
      v_req.status;
  END IF;

  IF p_actor_id <> v_req.requester_id
     AND p_actor_id IS DISTINCT FROM v_req.substitute_id THEN
    RAISE EXCEPTION 'Only the requester or assigned substitute can withdraw this request.';
  END IF;

  v_is_swap := (v_req.mode = 'swap');
  v_prev_substitute_id := v_req.substitute_id;

  -- Lock both user rows in deterministic order when credits need reversal
  IF NOT v_is_swap AND v_prev_substitute_id IS NOT NULL THEN
    PERFORM id
    FROM users
    WHERE id IN (v_req.requester_id, v_prev_substitute_id)
    ORDER BY id
    FOR UPDATE;
  END IF;

  IF p_actor_id = v_req.requester_id THEN
    -- Requester withdraws: cancel request permanently
    UPDATE substitution_requests
    SET status = 'cancelled'
    WHERE id = p_request_id;

    IF NOT v_is_swap AND v_prev_substitute_id IS NOT NULL THEN
      UPDATE users
      SET credit_balance = credit_balance + 1
      WHERE id = v_req.requester_id;

      UPDATE users
      SET credit_balance = credit_balance - 1
      WHERE id = v_prev_substitute_id;

      INSERT INTO credit_ledger (faculty_id, change, reason, request_id)
      VALUES
        (v_req.requester_id, 1, 'Reversal: requester withdrew substitution', p_request_id),
        (v_prev_substitute_id, -1, 'Reversal: requester withdrew substitution', p_request_id);
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'request_id', p_request_id,
      'action', 'cancelled',
      'credits_reversed', (NOT v_is_swap AND v_prev_substitute_id IS NOT NULL)
    );
  ELSE
    -- Substitute backs out: re-open slot in the Open Broadcast Pool
    UPDATE substitution_requests
    SET substitute_id = NULL,
        mode = 'broadcast',
        status = 'pending',
        expires_at = NULL
    WHERE id = p_request_id;

    IF NOT v_is_swap AND v_prev_substitute_id IS NOT NULL THEN
      UPDATE users
      SET credit_balance = credit_balance + 1
      WHERE id = v_req.requester_id;

      UPDATE users
      SET credit_balance = credit_balance - 1
      WHERE id = v_prev_substitute_id;

      INSERT INTO credit_ledger (faculty_id, change, reason, request_id)
      VALUES
        (v_req.requester_id, 1, 'Reversal: substitute backed out (re-broadcasted)', p_request_id),
        (v_prev_substitute_id, -1, 'Reversal: substitute backed out (re-broadcasted)', p_request_id);
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'request_id', p_request_id,
      'action', 'rebroadcasted',
      'credits_reversed', (NOT v_is_swap AND v_prev_substitute_id IS NOT NULL)
    );
  END IF;
END;
$$;

-- Allow client calls via Supabase RPC (anon for demo switcher mode, authenticated for Auth mode)
GRANT EXECUTE ON FUNCTION public.claim_substitution(UUID, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_mutual_swap(UUID, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.withdraw_substitution(UUID, UUID) TO anon, authenticated;
