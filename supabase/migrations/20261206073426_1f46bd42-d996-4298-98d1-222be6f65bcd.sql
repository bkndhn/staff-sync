CREATE OR REPLACE FUNCTION public.save_self_punch(p_staff uuid, p_kind text, p_status text, p_value numeric, p_rule_type text, p_rules jsonb, p_date date, p_time text, p_label text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE s public.staff%ROWTYPE; r public.attendance%ROWTYPE; was_absent boolean; previous_event timestamptz;
BEGIN
 IF p_kind NOT IN ('in','out','break_out','break_in') THEN RAISE EXCEPTION 'Unknown punch'; END IF;
 SELECT * INTO s FROM public.staff WHERE id=p_staff AND is_active;
 IF NOT FOUND THEN RAISE EXCEPTION 'Staff member is inactive'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_staff::text||':'||p_date::text,0));
 SELECT * INTO r FROM public.attendance WHERE tenant_id=s.tenant_id AND staff_id=p_staff::text AND date=p_date AND NOT is_part_time FOR UPDATE;
 SELECT max(created_at) INTO previous_event FROM public.punch_events WHERE tenant_id=s.tenant_id AND staff_id=p_staff::text;
 IF previous_event > now()-interval '60 seconds' THEN RAISE EXCEPTION 'You just punched. Wait a minute.'; END IF;
 IF nullif(r.arrival_time,'') IS NOT NULL AND nullif(r.leaving_time,'') IS NOT NULL THEN RAISE EXCEPTION 'Already clocked in and out today'; END IF;
 IF p_kind='in' AND nullif(r.arrival_time,'') IS NOT NULL THEN RAISE EXCEPTION 'Already clocked in'; END IF;
 IF p_kind<>'in' AND nullif(r.arrival_time,'') IS NULL THEN RAISE EXCEPTION 'Clock In first'; END IF;
 IF p_kind='break_out' AND r.break_time_out IS NOT NULL THEN RAISE EXCEPTION 'Break already started'; END IF;
 IF p_kind='break_in' AND (r.break_time_out IS NULL OR r.break_time_in IS NOT NULL) THEN RAISE EXCEPTION 'No open break'; END IF;
 IF p_kind='out' AND r.break_time_out IS NOT NULL AND r.break_time_in IS NULL THEN RAISE EXCEPTION 'End your break first'; END IF;
 was_absent := p_kind='in' AND r.status='Absent';
 IF r.id IS NULL THEN
  INSERT INTO public.attendance(tenant_id,staff_id,staff_name,location,floor,date,status,attendance_value,is_sunday,is_part_time,arrival_time,is_uninformed,applied_rule_type,applied_rule_details)
  VALUES(s.tenant_id,p_staff::text,s.name,s.location,s.floor,p_date,p_status,p_value,extract(dow FROM p_date)=0,false,p_time,false,p_rule_type,p_rules) RETURNING * INTO r;
 ELSE
  UPDATE public.attendance SET arrival_time=CASE WHEN p_kind='in' THEN p_time ELSE arrival_time END,
   leaving_time=CASE WHEN p_kind='out' THEN p_time ELSE leaving_time END,
   break_time_out=CASE WHEN p_kind='break_out' THEN p_time::time ELSE break_time_out END,
   break_time_in=CASE WHEN p_kind='break_in' THEN p_time::time ELSE break_time_in END,
   break_minutes=CASE WHEN p_kind='break_in' THEN greatest(0,extract(epoch FROM (p_time::time-break_time_out))/60)::int ELSE break_minutes END,
   is_uninformed=CASE WHEN p_kind='in' THEN false ELSE is_uninformed END,
   status=p_status,attendance_value=p_value,applied_rule_type=p_rule_type,applied_rule_details=p_rules
   WHERE id=r.id RETURNING * INTO r;
 END IF;
 INSERT INTO public.punch_events(tenant_id,staff_id,staff_name,location,date,event_time,kind,source,device_label)
 VALUES(s.tenant_id,p_staff::text,s.name,s.location,p_date,p_time,CASE WHEN p_kind IN ('in','break_in') THEN 'in' ELSE 'out' END,'web_portal',left(p_label,120));
 INSERT INTO public.audit_logs(tenant_id,action,staff_id,staff_name,performed_by,details,metadata)
 VALUES(s.tenant_id,CASE WHEN was_absent THEN 'absent_then_arrived' ELSE 'staff_phone_punch' END,p_staff::text,s.name,p_staff::text,
  format('%s: %s at %s',s.name,p_kind,p_time),jsonb_build_object('source','staff_phone','date',p_date,'kind',p_kind));
 RETURN jsonb_build_object('ok',true,'kind',p_kind,'date',p_date,'time',p_time,'wasAbsent',coalesce(was_absent,false),'record',to_jsonb(r));
END $$;
REVOKE ALL ON FUNCTION public.save_self_punch(uuid,text,text,numeric,text,jsonb,date,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_self_punch(uuid,text,text,numeric,text,jsonb,date,text,text) TO service_role;
CREATE OR REPLACE FUNCTION public.apply_weekoff_swap() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE s public.staff%ROWTYPE; work_shift text;
BEGIN
 IF NEW.status='approved' AND OLD.status='pending' THEN
  SELECT * INTO s FROM public.staff WHERE id::text=NEW.staff_id AND tenant_id=NEW.tenant_id AND is_active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Staff member is inactive or outside this company'; END IF;
  IF least(NEW.work_date,NEW.off_date)<(now() AT TIME ZONE 'Asia/Kolkata')::date THEN RAISE EXCEPTION 'Cannot approve past swap dates'; END IF;
  SELECT shift_key INTO work_shift FROM public.shift_rosters WHERE tenant_id=NEW.tenant_id AND staff_id=s.id AND date=NEW.off_date;
  IF work_shift IN ('Off','Leave') THEN RAISE EXCEPTION 'The requested day is already off'; END IF;
  work_shift := coalesce(work_shift,s.shift,'Both');
  INSERT INTO public.shift_rosters(tenant_id,staff_id,date,shift_key,location,is_published)
   VALUES(NEW.tenant_id,s.id,NEW.work_date,work_shift,s.location,true),(NEW.tenant_id,s.id,NEW.off_date,'Off',s.location,true)
   ON CONFLICT(staff_id,date) DO UPDATE SET shift_key=EXCLUDED.shift_key,location=EXCLUDED.location,is_published=true,updated_at=now();
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER zz_apply_weekoff_swap AFTER UPDATE ON public.weekoff_swap_requests FOR EACH ROW EXECUTE FUNCTION public.apply_weekoff_swap();