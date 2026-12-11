-- Sales dashboard: who is a rep, who gets credit for a firm, and demos booked.

-- 1. The people who share personal links. handle is the lower-case first name used as utm_content.
CREATE TABLE IF NOT EXISTS public.sales_reps (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  handle text NOT NULL UNIQUE CHECK (handle ~ '^[a-z0-9._-]{2,40}$'),
  display_name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  daily_targets jsonb NOT NULL DEFAULT '{"links":15,"signups":1,"demos":1}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.sales_reps ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sales_reps_read ON public.sales_reps;
CREATE POLICY sales_reps_read ON public.sales_reps FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.has_role(auth.uid(), 'super_admin') OR public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'sales_manager')
  );
DROP POLICY IF EXISTS sales_reps_write ON public.sales_reps;
CREATE POLICY sales_reps_write ON public.sales_reps FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin') OR public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'sales_manager'))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin') OR public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'sales_manager'));

-- 2. A manager's correction of who gets credit, kept apart from the tags the browser captured.
ALTER TABLE public.ca_firms
  ADD COLUMN IF NOT EXISTS credited_rep text,
  ADD COLUMN IF NOT EXISTS credited_rep_reason text,
  ADD COLUMN IF NOT EXISTS credited_rep_by uuid,
  ADD COLUMN IF NOT EXISTS credited_rep_at timestamptz,
  ADD COLUMN IF NOT EXISTS signup_helped_by text;

CREATE INDEX IF NOT EXISTS ca_firms_created_at_idx ON public.ca_firms (created_at DESC);
CREATE INDEX IF NOT EXISTS ca_billing_trial_started_idx ON public.ca_billing (trial_started_at);

-- 3. Demos booked. The booking happens in Calendly before there is a firm, so it is recorded with the visitor's tags and counted by rep.
CREATE TABLE IF NOT EXISTS public.sales_demo_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  handle text,
  medium text,
  campaign text,
  lead jsonb
);
ALTER TABLE public.sales_demo_events ENABLE ROW LEVEL SECURITY;
-- No policies: only the server (service role) reads or writes it.
CREATE INDEX IF NOT EXISTS sales_demo_events_created_idx ON public.sales_demo_events (created_at DESC);

-- 4. The new roles may be stored, and appear in Admin Team (same list as before plus the two sales roles).
ALTER TABLE public.user_roles DROP CONSTRAINT IF EXISTS user_roles_role_check;
ALTER TABLE public.user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role = ANY (ARRAY['super_admin', 'admin', 'ops_admin', 'support_agent', 'finance_manager', 'analyst', 'blog_admin', 'intern', 'content_collaborator', 'sales_manager', 'sales_rep']::public.app_role[]));

CREATE OR REPLACE FUNCTION public.admin_team()
RETURNS TABLE (user_id uuid, email text, roles text[], mfa_enabled boolean, last_sign_in_at timestamptz, banned_until timestamptz)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT u.id, u.email::text,
         array_agg(DISTINCT r.role::text ORDER BY r.role::text),
         EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = u.id AND f.status = 'verified'),
         u.last_sign_in_at,
         u.banned_until
  FROM auth.users u
  JOIN public.user_roles r ON r.user_id = u.id
  WHERE r.role::text IN ('super_admin', 'admin', 'ops_admin', 'support_agent', 'finance_manager', 'analyst', 'content_collaborator', 'sales_manager', 'sales_rep')
  GROUP BY u.id, u.email, u.last_sign_in_at, u.banned_until
  ORDER BY u.email;
$$;

-- 5. The trial_started analytics event is sent once per firm: the first browser to see the trial begin claims it.
ALTER TABLE public.ca_billing ADD COLUMN IF NOT EXISTS trial_event_sent_at timestamptz;
-- Firms that were already activated before this change must not send a trial_started event for an old upload.
UPDATE public.ca_billing SET trial_event_sent_at = trial_started_at WHERE trial_started_at IS NOT NULL AND trial_event_sent_at IS NULL;
