DO $$ DECLARE definition text; BEGIN
 definition := pg_get_functiondef('public.weekoff_swap_guard()'::regprocedure);
 definition := replace(definition, 'SELECT name, location INTO s FROM public.staff WHERE id::text = NEW.staff_id;', 'SELECT name, location INTO s FROM public.staff WHERE id::text = NEW.staff_id AND tenant_id = NEW.tenant_id AND is_active;');
 definition := replace(definition, 'current_date - 1', '(now() AT TIME ZONE ''Asia/Kolkata'')::date');
 definition := replace(definition, '    IF abs(NEW.off_date - NEW.work_date) > 14 THEN RAISE EXCEPTION ''The two days must be within 14 days of each other.''; END IF;', '');
 definition := replace(definition, '    IF greatest(NEW.work_date, NEW.off_date) > current_date + 60 THEN RAISE EXCEPTION ''You can ask at most 60 days ahead.''; END IF;', '');
 definition := replace(definition, '    NEW.reviewed_at := now();', '    IF NOT EXISTS (SELECT 1 FROM public.app_users a WHERE a.id::text=NEW.reviewed_by AND a.is_active AND (a.role=''super_admin'' OR (a.tenant_id=NEW.tenant_id AND (a.role=''admin'' OR (a.role=''manager'' AND a.location=NEW.location))))) THEN RAISE EXCEPTION ''Only an active manager in this branch or an administrator can decide a swap.''; END IF; NEW.reviewed_at := now();');
 EXECUTE definition;
END $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['accommodation_meals','shift_rosters','payroll_runs','payout_batches','payroll_snapshots','tax_declarations','attendance_regularizations','profile_change_requests','staff_grievances','old_staff_records','part_time_advance_tracking','part_time_settlements','app_settings','locations','designations','floors','salary_categories','location_shift_config','location_designation_shift_config','statutory_policies','workflow_configs'] LOOP
  EXECUTE format('CREATE TRIGGER zz_log_record_change AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.log_record_change()',t);
 END LOOP;
END $$;