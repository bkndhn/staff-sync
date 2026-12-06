import { handleSelfPunch } from './selfPunch.ts';
const assert = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };
const staff = {id:'fixture-staff', name:'Fixture',tenant_id:'fixture-company',location:'Fixture branch',is_active:true};
function fixture() {
 let saved: Record<string, unknown> | null = null;
 const admin = {
  from(table: string) {
   const response = {data: table==='staff' ? staff : table==='notification_preferences' ? {timezone:'Asia/Kolkata'} : table==='locations' ? {latitude:13,longitude:80,radius_meters:100} : table==='attendance' ? {status:'Absent',arrival_time:null} : table==='location_shift_config' || table==='punch_events' ? null : [], error:null};
   const q: any = {then:(resolve: any)=>Promise.resolve(response).then(resolve)};
   for (const m of ['select','eq','maybeSingle','order','limit','in','insert']) q[m]=()=>q;
   return q;
  },
  async rpc(name: string, params: Record<string,unknown>) {
   assert(name==='save_self_punch','Must use atomic transaction'); saved=params;
   return {data:{ok:true,record:{arrival_time:params.p_time,status:params.p_status}},error:null};
  }
 };
 return {admin,getSaved:()=>saved};
}
Deno.test('absent arrival uses server identity/time/status, not forged browser values',async()=>{
 const f=fixture();
 const r=await handleSelfPunch(f.admin,{id:staff.id},'staff',{values:{kind:'in',lat:13,lng:80,accuracy:10,status:'Manual Override',attendance_value:99,staff_id:'another-person',event_time:'00:00'}},{});
 assert(r.status===200,'Arrival must be accepted');
 const saved:any=f.getSaved();
 assert(saved?.p_staff===staff.id,'Identity must come from session');
 assert(saved.p_value<=1 && saved.p_status!=='Manual Override','Browser pay/status must be ignored');
 assert(saved.p_time!=='00:00','Time must come from server');
 const body=await r.json(); assert(body.data.record.arrival_time===saved.p_time,'Return the saved attendance for immediate UI refresh');
});
Deno.test('manager cannot impersonate a staff phone punch',async()=>{
 const f=fixture(); const r=await handleSelfPunch(f.admin,{id:staff.id},'manager',{values:{kind:'in'}},{});
 assert(r.status===403 && f.getSaved()===null,'Wrong role must not write');
});
Deno.test('phone punch with missing location fails closed',async()=>{
 const f=fixture(); const r=await handleSelfPunch(f.admin,{id:staff.id},'staff',{values:{kind:'in'}},{});
 assert(r.status===422 && f.getSaved()===null,'Missing GPS must not write');
});
Deno.test('forged GPS accuracy cannot widen the branch fence',async()=>{
 const f=fixture(); const r=await handleSelfPunch(f.admin,{id:staff.id},'staff',{values:{kind:'in',lat:13.01,lng:80,accuracy:150}},{});
 assert(r.status===403 && f.getSaved()===null,'Outside GPS must not write');
});
