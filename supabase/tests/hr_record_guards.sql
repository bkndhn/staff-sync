-- Rollback-only integration test: entirely fictional staff/manager; no phone pushes.
-- Success deliberately raises HR_GUARDS_OK so every fixture write is rolled back.
DO $$
DECLARE sid uuid := gen_random_uuid(); mid uuid := gen_random_uuid(); tid uuid;
 today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
 result jsonb; swapid uuid; rejected boolean; n integer;
BEGIN
 SELECT id INTO tid FROM public.tenants ORDER BY created_at LIMIT 1;
 INSERT INTO public.staff(id,tenant_id,name,location,type,experience,total_salary,joined_date,is_active,shift)
 VALUES(sid,tid,'QA rollback fixture','QA rollback branch','full-time','0',0,today::text,true,'Both');
 INSERT INTO public.app_users(id,tenant_id,email,password_hash,full_name,role,location,is_active)
 VALUES(mid,tid,mid::text||'@example.invalid','disabled-rollback-fixture','QA rollback manager','manager','QA rollback branch',true);
 INSERT INTO public.attendance(tenant_id,staff_id,date,status,attendance_value,is_part_time,is_uninformed)
 VALUES(tid,sid::text,today,'Absent',0,false,true);
 result := public.save_self_punch(sid,'in','Present',1,'global_fallback','{}',today,'10:00:00','QA fixture');
 IF result->>'ok'<>'true' OR result->>'wasAbsent'<>'true' OR result->'record'->>'arrival_time'<>'10:00:00' OR result->'record'->>'status'<>'Present' OR result->'record'->>'is_uninformed'<>'false' THEN
  RAISE EXCEPTION 'Incorrect saved attendance state: %', result;
 END IF;
 SELECT count(*) INTO n FROM public.punch_events WHERE staff_id=sid::text;
 IF n<>1 THEN RAISE EXCEPTION 'Expected exactly one saved punch, got %',n; END IF;
 rejected:=false;
 BEGIN PERFORM public.save_self_punch(sid,'in','Present',1,'global_fallback','{}',today,'10:01:00','QA fixture');
 EXCEPTION WHEN raise_exception THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Duplicate Clock In was accepted'; END IF;
 rejected:=false;
 BEGIN UPDATE public.punch_events SET event_time='11:00:00' WHERE staff_id=sid::text;
 EXCEPTION WHEN raise_exception THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Punch timestamp was editable'; END IF;
 INSERT INTO public.weekoff_swap_requests(tenant_id,staff_id,work_date,off_date,reason,status)
 VALUES(tid,sid::text,today+2,today+3,'QA rollback fixture','approved') RETURNING id INTO swapid;
 IF (SELECT status FROM public.weekoff_swap_requests WHERE id=swapid)<>'pending' THEN RAISE EXCEPTION 'Self approval at creation accepted'; END IF;
 rejected:=false;
 BEGIN UPDATE public.weekoff_swap_requests SET status='approved',reviewed_by=sid::text WHERE id=swapid;
 EXCEPTION WHEN raise_exception THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Self approval accepted'; END IF;
 UPDATE public.weekoff_swap_requests SET status='approved',reviewed_by=mid::text WHERE id=swapid;
 IF (SELECT shift_key FROM public.shift_rosters WHERE staff_id=sid AND date=today+2)<>'Both' OR
    (SELECT shift_key FROM public.shift_rosters WHERE staff_id=sid AND date=today+3)<>'Off' THEN RAISE EXCEPTION 'Approved swap did not update both roster dates'; END IF;
 rejected:=false;
 BEGIN UPDATE public.weekoff_swap_requests SET status='pending' WHERE id=swapid;
 EXCEPTION WHEN raise_exception THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Approved swap could be overwritten'; END IF;
 SELECT count(*) INTO n FROM public.audit_logs WHERE staff_id=sid::text;
 IF n<2 THEN RAISE EXCEPTION 'Saved attendance and requests missing from audit'; END IF;
 IF has_function_privilege('anon','public.save_self_punch(uuid,text,text,numeric,text,jsonb,date,text,text)','EXECUTE') OR
    has_function_privilege('authenticated','public.save_self_punch(uuid,text,text,numeric,text,jsonb,date,text,text)','EXECUTE') THEN RAISE EXCEPTION 'Browser can call punch transaction directly'; END IF;
 RAISE EXCEPTION 'HR_GUARDS_OK: saved absent arrival, one punch, duplicates blocked, history immutable, self-approval blocked, manager approval updates roster; all fixtures rolled back';
END $$;
