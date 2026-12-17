import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

const db=new PGlite();
const ids=Array.from({length:6},()=>crypto.randomUUID());
const [platform,companyAdmin,otherAdmin,driver,customer,outsider]=ids;
const check=(value,name)=>{assert.ok(value,name);console.log('PASS '+name)};
const query=(sql,args=[])=>db.query(sql,args);
async function login(id,role='authenticated') {
  await db.exec('reset role');
  await query("select set_config('request.jwt.claim.sub',$1,false)",[id||'']);
  await db.exec('set role '+role);
}
try {
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema auth;create table auth.users(id uuid primary key,email text,created_at timestamptz default now(),email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}',encrypted_password text,last_sign_in_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated,service_role;grant execute on function auth.uid() to authenticated,service_role;
    create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,unique(bucket_id,name));
    alter table storage.objects enable row level security;grant usage on schema storage to authenticated;grant select,insert on storage.objects to authenticated;`);
  for(const name of fs.readdirSync('supabase/migrations').filter(n=>n.endsWith('.sql')).sort())await db.exec(fs.readFileSync('supabase/migrations/'+name,'utf8'));
  for(let i=0;i<ids.length;i++)await query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[ids[i],`account${i}@example.invalid`]);
  await query('insert into sl_platform_admins(user_id) values($1)',[platform]);
  const a=(await query("insert into sl_workspaces(name,status) values('Company A','active') returning id")).rows[0].id;
  const b=(await query("insert into sl_workspaces(name,status) values('Company B','active') returning id")).rows[0].id;
  await query("insert into sl_memberships values($1,$2,'admin'),($3,$4,'admin')",[a,companyAdmin,b,otherAdmin]);
  await login(platform);
  check((await query('select sl_account_directory() accounts')).rows[0].accounts.length===6,'Platform directory includes registered accounts without staff memberships');
  await login(companyAdmin);
  check((await query('select sl_account_directory() accounts')).rows[0].accounts.length===1,'Company directory excludes unrelated accounts');
  const args=[a,'account3@example.invalid','Assigned Driver','+255700000001','driver',crypto.randomUUID()];
  const invitation=(await query('select sl_prepare_account_invitation($1,$2,$3,$4,$5,$6) invitation',args)).rows[0].invitation;
  check((await query('select sl_prepare_account_invitation($1,$2,$3,$4,$5,$6) invitation',args)).rows[0].invitation.id===invitation.id,'Invitation retries reuse the same request');
  await assert.rejects(query('select sl_prepare_account_invitation($1,$2,$3,$4,$5,$6)',[b,'account5@example.invalid','No Access','','finance',crypto.randomUUID()]));
  await assert.rejects(query('select sl_prepare_account_invitation($1,$2,$3,$4,$5,$6)',[a,'account1@example.invalid','Self','','admin',crypto.randomUUID()]));
  console.log('PASS Company administrators cannot assign another company or alter their own account');
  await login('', 'service_role');
  await query('select sl_complete_account_invitation($1,$2)',[invitation.id,driver]);
  await login(driver);
  check((await query('select role,must_change_password from sl_account_access')).rows[0].must_change_password,'Role assignment requires password setup');
  check((await query('select logistics_private.has_role($1,array[\'driver\']) allowed',[a])).rows[0].allowed===false,'Operational role stays locked until the password changes');
  await assert.rejects(query("select sl_submit_booking('Road Freight','A','B','Pickup','Delivery','Sender','1','Receiver','2',1,'Cargo')"));
  await assert.rejects(query('update sl_account_access set must_change_password=false'));
  await assert.rejects(query('select sl_complete_account_invitation($1,$2)',[invitation.id,driver]));
  console.log('PASS Pending users cannot bypass password setup through RPC or client writes');
  await login('', 'postgres');
  await query("update auth.users set encrypted_password='verified-auth-password-change' where id=$1",[driver]);
  await login(driver);
  check((await query('select must_change_password from sl_account_access')).rows[0].must_change_password===false,'An actual Auth password change unlocks the assigned dashboard');
  check((await query("select logistics_private.has_role($1,array['driver']) allowed",[a])).rows[0].allowed,'Assigned driver role activates after password setup');
  check((await query('select * from sl_drivers where user_id=$1',[driver])).rows.length===1,'Driver assignment creates its linked driver record');
  await login(companyAdmin);
  check((await query('select sl_account_directory() accounts')).rows[0].accounts.some(r=>r.id===driver&&r.role==='driver'&&r.company==='Company A'),'Directory shows the assigned role and company');
  await login(outsider);
  await assert.rejects(query('select sl_account_directory()'));
  await assert.rejects(query('select sl_prepare_account_invitation($1,$2,$3,$4,$5,$6)',args));
  console.log('PASS Customers cannot enumerate accounts or grant roles');

  await login(customer);
  const submitted=['Air Freight','Dar es Salaam','Zanzibar','Ilala pickup address','Kiembe Samaki delivery address','Sender Full Name','+255700000011','Receiver Full Name','+255700000012',20,'Shoes cargo\nHandle with care'];
  const booking=(await query('select sl_submit_booking($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) id',submitted)).rows[0].id;
  const saved=(await query('select * from sl_bookings where id=$1',[booking])).rows[0];
  const keys=['service_type','origin_city','destination_city','pickup_address','delivery_address','sender_name','sender_phone','recipient_name','recipient_phone','weight_kg','description'];
  assert.deepEqual(keys.map(key=>key==='weight_kg'?Number(saved[key]):saved[key]),submitted);
  console.log('PASS All eleven booking form values are preserved for the request details view');
  await login(outsider);await assert.rejects(query('select sl_cancel_booking($1,$2)',[booking,'Unauthorized cancellation']));
  await login(companyAdmin);await assert.rejects(query('select sl_cancel_booking($1,$2)',[booking,'Provider cannot cancel customer request']));
  await login(customer);await assert.rejects(query('select sl_cancel_booking($1,$2)',[booking,'x']));
  await query('select sl_cancel_booking($1,$2)',[booking,'Customer changed delivery plans']);
  check((await query('select status,reason from sl_bookings where id=$1',[booking])).rows[0].status==='cancelled','Customer can cancel a request with a recorded reason');
  await assert.rejects(query('select sl_cancel_booking($1,$2)',[booking,'Duplicate cancellation']));
  console.log('PASS Unauthorized, reasonless and duplicate status changes are rejected');
  const accepted=(await query('select sl_submit_booking($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) id',submitted)).rows[0].id;
  await login('','postgres');
  await query("insert into sl_service_areas(workspace_id,origin_city,destination_city,service_type) values($1,'Dar es Salaam','Zanzibar','Air Freight')",[a]);
  await query("insert into sl_provider_verifications(workspace_id,registration_number,document_path,status) values($1,'LOCAL-TEST','local-test-only.pdf','approved')",[a]);
  await login(platform);await query('select sl_assign_booking($1,$2)',[accepted,a]);
  await login(companyAdmin);await query("select sl_respond_booking($1,'quoted',50000,2,'Quoted transit')",[accepted]);
  await login(customer);await query('select sl_accept_quote($1)',[accepted]);
  check((await query('select status from sl_bookings where id=$1',[accepted])).rows[0].status==='accepted','Assignment, quotation and customer approval persist their status transitions');
  await login(companyAdmin);await query("select sl_create_booking_shipment($1,50000,'Box',now()+interval '1 day')",[accepted]);
  await login(platform);await assert.rejects(query('select sl_cancel_booking($1,$2)',[accepted,'Cannot cancel after shipment creation']));
  check((await query('select status from sl_bookings where id=$1',[accepted])).rows[0].status==='shipment_created','Shipment creation locks the booking against later cancellation');
  const journey=(await query('select id,tracking_number from sl_shipments where booking_id=$1',[accepted])).rows[0];
  const stops=[{name:'A',latitude:1,longitude:1},{name:'B',latitude:2,longitude:2}];
  const savePlan=(values,previous=null)=>query('select sl_plan_shipment($1,$2::jsonb,$3)',[journey.id,JSON.stringify(values),previous]);
  await login(companyAdmin);
  await assert.rejects(savePlan([{...stops[0],latitude:91},stops[1]]));
  await savePlan(stops);
  const revision=(await query('select updated_at::text from sl_shipment_plans')).rows[0].updated_at;
  await savePlan([stops[0],{name:'Stop',latitude:1.4,longitude:1.5},stops[1]],revision);
  await assert.rejects(savePlan(stops,revision));
  // Existing integrations can continue writing until the optional socket-only cutover.
  await query('begin')
  await query('insert into sl_location_updates(workspace_id,shipment_id,latitude,longitude) values($1,$2,1.4,1.5)',[a,journey.id])
  await login(customer)
  assert.equal((await query('select latitude from sl_shipments where id=$1',[journey.id])).rows[0].latitude,1.4)
  await query('rollback')
  await login(companyAdmin)
  const access=async (kind,id)=>(await query('select sl_live_access($1,$2) grant_info',[kind,id])).rows[0].grant_info;
  assert.equal((await access('dispatch',a)).workspace,a);
  await login(driver);
  const linked=await access('driver',a);
  assert.equal(linked.available,true);
  await login(companyAdmin);
  await query('begin');
  const routeVehicle=(await query("insert into sl_vehicles(workspace_id,plate_number,type,capacity_kg) values($1,'TEST-1','Truck',500) returning id",[a])).rows[0].id;
  await query("select sl_assign_task('pickup',(select id from sl_pickups where shipment_id=$1),$2,$3)",[journey.id,linked.driver,routeVehicle]);
  await login(outsider);
  assert.equal(await access('watch',journey.id),null);
  assert.equal(await access('driver',a),null);
  assert.equal(await access('dispatch',a),null);
  await login(customer);
  check((await query('select * from sl_shipment_plans where shipment_id=$1',[journey.id])).rows[0].stops.length===3,'Customer reads the itinerary for the authorized shipment');
  check((await access('watch',journey.id)).driver===linked.driver,'Only authorized users can watch the assigned driver');
  assert.equal(await access('dispatch',a),null);
  assert.equal((await query('select latitude from sl_shipments where id=$1',[journey.id])).rows[0].latitude,null);
  if(process.argv.includes('--tracking')){
    const {runTracking}=await import('./tracking-browser.mjs')
    const accounts=new Map([['driver',driver],['provider',companyAdmin],['account',customer],['outsider',outsider],['admin',platform]])
    // Serialize identities on the one local database connection.
    let tail=Promise.resolve()
    const authorize=(role,kind,id)=>{
      const next=tail.then(async()=>{
        const user=accounts.get(role)
        if(!user)return null
        await login(user)
        return access(kind,id)
      })
      tail=next.catch(()=>{})
      return next
    }
    await runTracking({w:a,shipmentId:journey.id,driverId:linked.driver,accounts,authorize})
    await tail
    await login(customer)
    assert.equal((await query('select count(*)::int n from sl_location_updates where shipment_id=$1',[journey.id])).rows[0].n,0)
    console.log('PASS No socket positions stored')
  }
  await query('rollback');await login(customer);
  await assert.rejects(savePlan(stops,revision),/unavailable/);
  await login(otherAdmin);
  await assert.rejects(savePlan(stops,revision),/unavailable/);
  check(!(await query('select * from sl_shipment_plans')).rows.length,'Other company cannot access the itinerary');
  await login(outsider);
  check(!(await query('select * from sl_shipments where tracking_number=$1',[journey.tracking_number])).rows.length,'Knowing a tracking number grants no access');
  await login(platform);

  const features={freight:true,last_mile:true,warehousing:false,vehicle_only:true,with_driver:true,dispatch:true};
  await login(platform);await query('select sl_request_service_change($1,$2,$3)',[a,features,'Enable fleet services']);
  await login(companyAdmin);
  const details={workspace_id:a,title:'Air cargo service',category:'Air Freight',status:'published',description:'Actual coverage',min_weight:1,max_weight:1000,contact_email:'private@example.invalid',public_contacts:false};
  const routes=[{origin_country:'Tanzania',origin_city:'Dar es Salaam',destination_country:'Tanzania',destination_city:'Zanzibar',direction:'round_trip'}];
  const listing=(await query('select sl_save_service_listing(null,$1,$2) id',[details,routes])).rows[0].id;
  await login('','anon');
  const published=(await query('select sl_discover_listings() data')).rows[0].data;
  check(published.length===1&&published[0].contact_email===null,'Anonymous discovery projects published services without private contacts');
  await assert.rejects(query('select * from sl_service_listings'));
  check((await query('select sl_discover_listings($1) data',[{origin_city:'Zanzibar',destination_city:'Dar es Salaam'}])).rows[0].data.length===1,'Round-trip listing matches reverse route');
  check((await query('select sl_discover_listings($1) data',[{weight_kg:2000}])).rows[0].data.length===0,'Discovery rejects cargo exceeding published weight limits');
  await login(otherAdmin);await assert.rejects(query('select sl_save_service_listing($1,$2,$3)',[listing,{...details,workspace_id:b},routes]));
  check((await query('select * from sl_service_listings')).rows.length===0,'Another company cannot read or edit private listings');
  await login(customer);
  const extended={origin_city:'Dar es Salaam',destination_city:'Zanzibar',pickup_address:'Ilala pickup',delivery_address:'Zanzibar delivery',sender_name:'Sender',sender_phone:'12345678',recipient_name:'Receiver',recipient_phone:'87654321',description:'Shoes',weight_kg:20,package_count:2,length_cm:60,width_cm:40,height_cm:30,sender_email:'sender@example.invalid',recipient_email:'receiver@example.invalid',collection_method:'pickup',pickup_date:'2030-01-01'};
  await assert.rejects(query('select sl_request_cargo_quote($1,$2,false)',[listing,extended]));
  const full=(await query('select sl_request_cargo_quote($1,$2,true) id',[listing,extended])).rows[0].id;
  const actual=(await query('select * from sl_bookings where id=$1',[full])).rows[0];
  check(actual.workspace_id===a&&actual.status==='assigned'&&actual.shipment_details.sender_email===extended.sender_email&&actual.shipment_details.length_cm===60,'Full cargo request preserves extra form fields and selected provider');
  const conversation=(await query('select sl_start_conversation($1,$2) id',[listing,full])).rows[0].id;
  await query('select sl_send_message($1,$2)',[conversation,'Please confirm pickup']);
  await login(companyAdmin);await query('select sl_send_message($1,$2)',[conversation,'We received your request']);
  check((await query('select sl_conversation_messages($1) data',[conversation])).rows[0].data.length===2,'Customer and authorized provider exchange real persisted messages');
  await login(outsider);await assert.rejects(query('select sl_send_message($1,$2)',[conversation,'Unauthorized']));
  await assert.rejects(query('select sl_conversation_messages($1)',[conversation]));
  check((await query('select * from sl_conversations')).rows.length===0,'Unrelated customers cannot read conversations or send messages');
  await login(companyAdmin);await query('select sl_save_service_listing($1,$2,$3)',[listing,{...details,status:'paused'},routes]);
  await login(customer);check((await query('select sl_start_conversation($1,$2) id',[listing,full])).rows[0].id===conversation,'Historical booking conversations remain available after listing is paused');
  await login(companyAdmin);
  const hireListing=(await query('select sl_save_service_listing(null,$1,$2) id',[{...details,title:'Vehicle with driver',category:'Vehicle Hire',hire_mode:'with_driver'},routes])).rows[0].id;
  const vehicle=(await query("insert into sl_vehicles(workspace_id,plate_number,type,capacity_kg) values($1,'TEST-LOCAL','Truck',2000) returning id",[a])).rows[0].id;
  const driverRecord=(await query('select id from sl_drivers where user_id=$1',[driver])).rows[0].id;
  await login(customer);
  const hireDetails={consent:true,pickup_city:'Dar es Salaam',pickup_address:'Ilala warehouse',usage_area:'Zanzibar',starts_at:new Date(Date.now()+86400000).toISOString(),ends_at:new Date(Date.now()+172800000).toISOString(),purpose:'Business delivery',cargo_description:'Shoes cargo',weight_kg:100,contact_name:'Customer Name',contact_phone:'12345678',contact_email:'customer@example.invalid',loading_help:true};
  await assert.rejects(query('select sl_request_vehicle_hire($1,$2)',[hireListing,{...hireDetails,consent:false}]));
  const hire=(await query('select sl_request_vehicle_hire($1,$2) id',[hireListing,hireDetails])).rows[0].id;
  await assert.rejects(query("select sl_hire_action($1,'assigned',null,null,$2,$3)",[hire,vehicle,driverRecord]));
  await login(companyAdmin);await query("select sl_hire_action($1,'quoted',50000,'Hire quote')",[hire]);
  await login(customer);await query("select sl_hire_action($1,'accepted')",[hire]);
  await login(companyAdmin);await query("select sl_hire_action($1,'assigned',null,null,$2,$3)",[hire,vehicle,driverRecord]);
  check((await query('select status,purpose from sl_hire_requests where id=$1',[hire])).rows[0].purpose==='Business delivery','Hire request preserves the trip purpose');
  check((await query('select status from sl_drivers where id=$1',[driverRecord])).rows[0].status==='assigned','Hire assignment reserves the driver across cargo and fleet workflows');
  check((await query('select status from sl_hire_requests where id=$1',[hire])).rows[0].status==='assigned','Hire quotation, customer acceptance and vehicle assignment persist');
  await login(platform);await assert.rejects(query('select sl_request_service_change($1,$2,$3)',[a,{...features,with_driver:false},'Disable active service']));
  check((await query('select * from sl_bookings where id=$1',[full])).rows.length===1,'Capability protection preserves active jobs and existing bookings');
  await login(driver);await query("select sl_hire_action($1,'on_trip')",[hire]);await query("select sl_hire_action($1,'returned')",[hire]);
  await login(companyAdmin);await query("select sl_hire_action($1,'completed')",[hire]);
  check((await query('select status from sl_vehicles where id=$1',[vehicle])).rows[0].status==='available','Assigned driver can record trip and return, releasing the vehicle');

  await login(companyAdmin);
  const warehouse=(await query("insert into sl_facilities(workspace_id,name,type,capacity,city,address) values($1,'Main Warehouse','Warehouse',10000,'Dar es Salaam','Local test') returning id",[a])).rows[0].id;
  const bin1=(await query('insert into sl_storage_locations(workspace_id,warehouse_id,capacity_kg) values($1,$2,100) returning code',[a,warehouse])).rows[0].code;
  const bin2=(await query('insert into sl_storage_locations(workspace_id,warehouse_id,capacity_kg) values($1,$2,100) returning code',[a,warehouse])).rows[0].code;
  check(bin1==='CA-0001'&&bin2==='CA-0002','Bin codes use the company acronym and an atomic increasing number');
  await query('select sl_add_booking_comment($1,$2)',[full,'Please confirm receiver phone']);
  await login(customer);check((await query('select body from sl_booking_comments where booking_id=$1',[full])).rows[0].body==='Please confirm receiver phone','Requester sees the provider response comment');
  await login(outsider);check((await query('select * from sl_booking_comments')).rows.length===0,'Unrelated accounts cannot read request comments');await assert.rejects(query('select sl_add_booking_comment($1,$2)',[full,'Unrelated reply']));
  await login(companyAdmin);await assert.rejects(query('select sl_set_enterprise_tools($1,$2,$3)',[companyAdmin,a,['fleet']]));
  await login(platform);await query('select sl_set_enterprise_tools($1,$2,$3)',[companyAdmin,a,['fleet']]);
  await login(companyAdmin);check((await query('select * from sl_bookings')).rows.length===0,'Enterprise tools restrict unassigned cargo data in RLS');
  check((await query('select * from sl_vehicles')).rows.length===1,'Assigned fleet tools retain authorized vehicle records');
  await assert.rejects(query('select sl_submit_booking($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',submitted));
  await assert.rejects(query('select sl_account_directory()'));
  await assert.rejects(query("select sl_book_shipment(null,20,'Sender','s@example.invalid','12345678','Pickup','Receiver','87654321','Delivery')"),/tool has not been assigned|permission denied/);await assert.rejects(query('select sl_remove_member($1,$2)',[a,driver]),/tool has not been assigned|permission denied/);check((await query('select * from sl_booking_comments')).rows.length===0,'Enterprise tool restrictions also cover shared comments');
  check(true,'Enterprise accounts cannot bypass unassigned tools through RPC');
  await login(platform);const personal=(await query('select sl_create_individual_provider($1,$2,$3,$4) id',[outsider,'Solo Fleet','fleet',['fleet']])).rows[0].id;
  check((await query('select provider_kind from sl_workspaces where id=$1',[personal])).rows[0].provider_kind==='individual','Platform can provision one individual provider workspace with custom tools');
  check((await query('select vehicle_only,freight from sl_company_capabilities where workspace_id=$1',[personal])).rows[0].vehicle_only===true,'Fleet provider receives fleet capabilities');
  await login(outsider);check((await query('select must_change_password from sl_account_access')).rows[0].must_change_password===true,'New individual providers must set their own password before access');
  await login('','postgres');await query("update auth.users set encrypted_password='individual-password-change' where id=$1",[outsider]);await login(outsider);
  await assert.rejects(query('select sl_submit_booking($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',submitted));
  check((await query('select * from sl_enterprise_tools')).rows.length===1,'Individual provider only sees their own tool assignment');

  await login(customer);
  const syncId=crypto.randomUUID(),commentPayload={booking:full,comment:'Offline comment synced once'};
  const firstSync=(await query("select sl_sync_operation($1,'rpc','sl_add_booking_comment',$2) data",[syncId,commentPayload])).rows[0].data;
  const replaySync=(await query("select sl_sync_operation($1,'rpc','sl_add_booking_comment',$2) data",[syncId,commentPayload])).rows[0].data;
  check(firstSync===syncId&&replaySync===syncId&&(await query('select * from sl_booking_comments where id=$1',[syncId])).rows.length===1,'Offline replay is idempotent and preserves the queued record ID');
  await assert.rejects(query("select sl_sync_operation($1,'rpc','sl_add_booking_comment',$2)",[syncId,{...commentPayload,comment:'Different payload'}]));
  const addressId=crypto.randomUUID(),address={id:addressId,user_id:customer,name:'Offline address',city:'Dar es Salaam',address:'Test-only address'};
  await query("select sl_sync_operation($1,'insert','sl_addresses',$2)",[crypto.randomUUID(),address]);
  const addressBase=(await query('select to_jsonb(t) data from sl_addresses t where id=$1',[addressId])).rows[0].data;
  await query("select sl_sync_operation($1,'update','sl_addresses',$2,$3,$4)",[crypto.randomUUID(),{address:'Updated address'},addressId,addressBase]);
  await assert.rejects(query("select sl_sync_operation($1,'update','sl_addresses',$2,$3,$4)",[crypto.randomUUID(),{address:'Stale overwrite'},addressId,addressBase]));
  check((await query('select address from sl_addresses where id=$1',[addressId])).rows[0].address==='Updated address','Offline edits reject stale conflicting changes');
  await assert.rejects(query("select sl_sync_operation($1,'insert','sl_vehicles',$2)",[crypto.randomUUID(),{id:crypto.randomUUID(),workspace_id:a,plate_number:'DENIED',type:'Truck',capacity_kg:100}]));
  await assert.rejects(query("select sl_sync_operation($1,'rpc','sl_set_enterprise_tools',$2)",[crypto.randomUUID(),{}]));
  check(true,'Sync cannot bypass company RLS or invoke account administration');
  const prefs={user_id:customer,origin_city:'Dar es Salaam',destination_city:'Zanzibar',weight_kg:20};
  await query("select sl_sync_operation($1,'upsert','sl_customer_preferences',$2,$3)",[crypto.randomUUID(),prefs,customer]);
  const preferenceBase=(await query('select to_jsonb(t) data from sl_customer_preferences t where user_id=$1',[customer])).rows[0].data;
  await query("select sl_sync_operation($1,'upsert','sl_customer_preferences',$2,$3,$4)",[crypto.randomUUID(),{...prefs,weight_kg:30},customer,preferenceBase]);
  check(Number((await query('select weight_kg from sl_customer_preferences where user_id=$1',[customer])).rows[0].weight_kg)===30,'Offline upserts preserve existing preference records');
  await login(platform);const bookingBase=(await query('select to_jsonb(t) data from sl_bookings t where id=$1',[full])).rows[0].data;
  await query("select sl_sync_operation($1,'rpc','sl_respond_booking',$2,null,$3)",[crypto.randomUUID(),{booking:full,decision:'quoted',amount:1000,transit_days:2,note:'Offline quote'},bookingBase]);
  check((await query('select status from sl_bookings where id=$1',[full])).rows[0].status==='quoted','Offline status changes run the existing validated workflow');
  await db.exec('reset role')
  await db.exec(fs.readFileSync('supabase/optional_socket_only.sql','utf8'))
  await login(companyAdmin)
  await assert.rejects(query('insert into sl_location_updates(workspace_id,shipment_id,latitude,longitude) values($1,$2,1.4,1.5)',[a,journey.id]))
  // Test the guard itself even when the current owner's RLS filters out this row.
  await db.exec('reset role')
  await assert.rejects(query('update sl_shipments set latitude=1,longitude=2 where id=$1',[journey.id]),/tracking socket/)
  console.log('PASS Optional socket-only cutover blocks legacy GPS writes')
} finally {await db.close()}
