-- 0. Audit entries written by the database get an id automatically.
ALTER TABLE public.audit_logs ALTER COLUMN id SET DEFAULT ('audit_' || replace(gen_random_uuid()::text, '-', ''));

-- 1. Weekly off swap requests --------------------------------------------------
CREATE TABLE public.weekoff_swap_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id),
  staff_id text NOT NULL,
  staff_name text,
  location text,
  work_date date NOT NULL,
  off_date date NOT NULL,
  reason text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending',
  manager_comment text,
  reviewed_by text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.weekoff_swap_requests TO service_role;
ALTER TABLE public.weekoff_swap_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY "service role manages weekoff swaps" ON public.weekoff_swap_requests
  FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE INDEX weekoff_swap_tenant_status_idx ON public.weekoff_swap_requests (tenant_id, status, work_date);
CREATE UNIQUE INDEX weekoff_swap_one_active_idx ON public.weekoff_swap_requests (staff_id, work_date)
  WHERE status IN ('pending', 'approved');

CREATE TRIGGER trg_stamp_tenant_id BEFORE INSERT ON public.weekoff_swap_requests
  FOR EACH ROW EXECUTE FUNCTION public.stamp_tenant_id();

CREATE OR REPLACE FUNCTION public.weekoff_swap_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE s record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'pending' THEN RAISE EXCEPTION 'Decided swap requests cannot be deleted.'; END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.status := 'pending'; NEW.reviewed_by := NULL; NEW.reviewed_at := NULL; NEW.manager_comment := NULL;
    SELECT name, location INTO s FROM public.staff WHERE id::text = NEW.staff_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unknown staff member.'; END IF;
    NEW.staff_name := s.name; NEW.location := s.location;
    IF NEW.work_date = NEW.off_date THEN RAISE EXCEPTION 'Pick two different days.'; END IF;
    IF least(NEW.work_date, NEW.off_date) < current_date - 1 THEN RAISE EXCEPTION 'Swap days cannot be in the past.'; END IF;
    IF abs(NEW.off_date - NEW.work_date) > 14 THEN RAISE EXCEPTION 'The two days must be within 14 days of each other.'; END IF;
    IF greatest(NEW.work_date, NEW.off_date) > current_date + 60 THEN RAISE EXCEPTION 'You can ask at most 60 days ahead.'; END IF;
    IF length(trim(coalesce(NEW.reason, ''))) < 3 THEN RAISE EXCEPTION 'Give a short reason.'; END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: the request itself never changes after it is sent.
  IF NEW.staff_id <> OLD.staff_id OR NEW.work_date <> OLD.work_date OR NEW.off_date <> OLD.off_date
     OR NEW.reason IS DISTINCT FROM OLD.reason OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.staff_name IS DISTINCT FROM OLD.staff_name OR NEW.location IS DISTINCT FROM OLD.location
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Swap details cannot be changed after sending. Cancel it and send a new one.';
  END IF;
  IF OLD.status <> 'pending' THEN
    IF NEW.status IS DISTINCT FROM OLD.status OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
       OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at OR NEW.manager_comment IS DISTINCT FROM OLD.manager_comment THEN
      RAISE EXCEPTION 'This swap request is already decided.';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status NOT IN ('pending', 'approved', 'rejected', 'cancelled') THEN
    RAISE EXCEPTION 'Unknown status %', NEW.status;
  END IF;
  IF NEW.status IN ('approved', 'rejected') THEN
    IF coalesce(NEW.reviewed_by, '') = '' THEN RAISE EXCEPTION 'The approver must be recorded.'; END IF;
    IF NEW.reviewed_by = NEW.staff_id THEN RAISE EXCEPTION 'Nobody can approve their own swap.'; END IF;
    NEW.reviewed_at := now();
    BEGIN
      INSERT INTO public.staff_notifications (tenant_id, staff_id, type, title, message, tab_id)
      VALUES (NEW.tenant_id, NEW.staff_id::uuid, 'weekoff_swap',
        CASE WHEN NEW.status = 'approved' THEN 'Weekly off swap approved' ELSE 'Weekly off swap rejected' END,
        format('Work on %s, off on %s.%s', to_char(NEW.work_date, 'DD Mon'), to_char(NEW.off_date, 'DD Mon'),
          CASE WHEN coalesce(NEW.manager_comment, '') <> '' THEN ' Note: ' || left(NEW.manager_comment, 200) ELSE '' END),
        'leave');
    EXCEPTION WHEN invalid_text_representation THEN NULL;
    END;
  ELSE
    NEW.reviewed_by := NULL; NEW.reviewed_at := NULL;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE TRIGGER weekoff_swap_guard BEFORE INSERT OR UPDATE OR DELETE ON public.weekoff_swap_requests
  FOR EACH ROW EXECUTE FUNCTION public.weekoff_swap_guard();

-- 2. Change log on every sensitive record ------------------------------------
CREATE OR REPLACE FUNCTION public.mask_last4(v jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN v IS NULL OR v = 'null'::jsonb THEN v
              ELSE to_jsonb('••••' || right(v #>> '{}', 4)) END
$$;

CREATE OR REPLACE FUNCTION public.log_record_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  o jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  n jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  hidden text[] := ARRAY['password_hash','reset_pin','reset_pin_expires_at','pin','pin_hash','descriptor','updated_at','created_at','applied_rule_details'];
  bank text[] := ARRAY['bank_account_number','ifsc_code','bank_name','upi_id','payment_mode'];
  k text; b jsonb := '{}'::jsonb; a jsonb := '{}'::jsonb;
  act text := 'record_' || lower(TG_OP);
  tenant uuid; rid text; sid text; sname text; claims jsonb; bank_changed boolean := false; adm record;
  d date;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    FOR k IN SELECT jsonb_object_keys(n) LOOP
      IF k = ANY(hidden) THEN CONTINUE; END IF;
      IF (o -> k) IS DISTINCT FROM (n -> k) THEN
        IF k = ANY(bank) THEN bank_changed := true; END IF;
        IF k IN ('bank_account_number', 'upi_id') THEN
          b := b || jsonb_build_object(k, public.mask_last4(o -> k));
          a := a || jsonb_build_object(k, public.mask_last4(n -> k));
        ELSE
          b := b || jsonb_build_object(k, o -> k);
          a := a || jsonb_build_object(k, n -> k);
        END IF;
      END IF;
    END LOOP;
    IF a = '{}'::jsonb THEN RETURN NEW; END IF;
  ELSE
    b := CASE WHEN o IS NULL THEN NULL ELSE (o - hidden) END;
    a := CASE WHEN n IS NULL THEN NULL ELSE (n - hidden) END;
    IF b ? 'bank_account_number' THEN b := jsonb_set(b, '{bank_account_number}', public.mask_last4(b -> 'bank_account_number')); END IF;
    IF a ? 'bank_account_number' THEN a := jsonb_set(a, '{bank_account_number}', public.mask_last4(a -> 'bank_account_number')); END IF;
  END IF;

  tenant := coalesce(nullif(n ->> 'tenant_id', '')::uuid, nullif(o ->> 'tenant_id', '')::uuid);
  rid := coalesce(n ->> 'id', o ->> 'id');
  sid := coalesce(n ->> 'staff_id', o ->> 'staff_id', CASE WHEN TG_TABLE_NAME = 'staff' THEN rid END);
  sname := coalesce(n ->> 'staff_name', o ->> 'staff_name', CASE WHEN TG_TABLE_NAME = 'staff' THEN coalesce(n ->> 'name', o ->> 'name') END);
  BEGIN claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb; EXCEPTION WHEN others THEN claims := NULL; END;

  IF TG_OP = 'DELETE' THEN act := 'record_delete'; END IF;
  IF TG_TABLE_NAME = 'attendance' THEN
    d := coalesce(nullif(n ->> 'date', ''), o ->> 'date')::date;
    IF TG_OP = 'UPDATE' AND o ->> 'status' = 'Absent' AND n ->> 'status' <> 'Absent' AND coalesce(n ->> 'arrival_time', '') <> '' AND d = current_date THEN
      act := 'absent_then_arrived';
    ELSIF TG_OP <> 'INSERT' AND d < current_date - 1 THEN
      act := 'attendance_backdated_edit';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'staff' AND bank_changed THEN act := 'bank_details_changed'; END IF;

  INSERT INTO public.audit_logs (tenant_id, action, staff_id, staff_name, details, performed_by, before, after, metadata)
  VALUES (tenant, act, sid, sname,
    format('%s on %s%s', initcap(lower(TG_OP)), TG_TABLE_NAME, CASE WHEN sname IS NOT NULL THEN ' · ' || sname ELSE '' END),
    'database', b, a,
    jsonb_build_object('table', TG_TABLE_NAME, 'row_id', rid, 'op', TG_OP, 'source', coalesce(claims ->> 'role', current_user)));

  IF act = 'bank_details_changed' THEN
    INSERT INTO public.staff_notifications (tenant_id, staff_id, type, title, message, tab_id)
    VALUES (tenant, (n ->> 'id')::uuid, 'security', 'Your salary bank details were changed',
      'If you did not ask for this change, tell HR right away.', 'profile');
    FOR adm IN SELECT id FROM public.app_users WHERE tenant_id = tenant AND role = 'admin' AND is_active = true LOOP
      INSERT INTO public.staff_notifications (tenant_id, app_user_id, type, title, message, tab_id)
      VALUES (tenant, adm.id, 'security', 'Bank details changed: ' || coalesce(sname, 'staff'),
        'Check the audit log to confirm this change was genuine.', 'Audit Log');
    END LOOP;
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
REVOKE ALL ON FUNCTION public.log_record_change() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['advances','advance_entries','salary_manual_overrides','salary_disbursements','salary_hikes',
    'loan_requests','expense_claims','petty_cash_sheets','petty_cash_expenses','petty_cash_staff_meals','petty_cash_transports',
    'payout_batch_items','staff_documents','weekoff_swap_requests'] LOOP
    EXECUTE format('CREATE TRIGGER zz_log_record_change AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.log_record_change()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['attendance','staff','app_users','leave_requests','face_embeddings'] LOOP
    EXECUTE format('CREATE TRIGGER zz_log_record_change AFTER UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.log_record_change()', t);
  END LOOP;
END $$;

-- 3. Punch records are append-only ------------------------------------------
CREATE OR REPLACE FUNCTION public.punch_event_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Only allowed once the staff member themself has been removed (company clean-up).
    IF EXISTS (SELECT 1 FROM public.staff WHERE id::text = OLD.staff_id) THEN
      RAISE EXCEPTION 'Punch records cannot be deleted.';
    END IF;
    RETURN OLD;
  END IF;
  IF (to_jsonb(NEW) - 'photo_path') IS DISTINCT FROM (to_jsonb(OLD) - 'photo_path') THEN
    RAISE EXCEPTION 'Punch records cannot be changed.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER punch_event_guard BEFORE UPDATE OR DELETE ON public.punch_events
  FOR EACH ROW EXECUTE FUNCTION public.punch_event_guard();

-- 4. Attendance is locked once that month's salary is approved ---------------
CREATE OR REPLACE FUNCTION public.attendance_period_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE r record; d date; t uuid;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      (CASE WHEN TG_OP <> 'DELETE' THEN NEW.date END, CASE WHEN TG_OP <> 'DELETE' THEN NEW.tenant_id END),
      (CASE WHEN TG_OP <> 'INSERT' THEN OLD.date END, CASE WHEN TG_OP <> 'INSERT' THEN OLD.tenant_id END)) v(dd, tt)
  LOOP
    d := r.dd; t := r.tt;
    CONTINUE WHEN d IS NULL;
    IF EXISTS (SELECT 1 FROM public.payroll_runs pr
               WHERE pr.tenant_id IS NOT DISTINCT FROM t
                 AND pr.month = extract(month FROM d)::int - 1 AND pr.year = extract(year FROM d)::int
                 AND pr.status IN ('Approved', 'Locked')) THEN
      RAISE EXCEPTION 'Salary for % is already approved, so its attendance is locked. Reopen the payroll first.', to_char(d, 'Mon YYYY');
    END IF;
  END LOOP;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER zz_attendance_period_guard BEFORE INSERT OR UPDATE OR DELETE ON public.attendance
  FOR EACH ROW EXECUTE FUNCTION public.attendance_period_guard();