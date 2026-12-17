-- Shipment-specific snapshots avoid changing other journeys when a route template changes.
create table public.sl_shipment_plans (
 shipment_id uuid primary key,
 workspace_id uuid not null,
 stops jsonb not null check (jsonb_typeof(stops)='array' and jsonb_array_length(stops) between 2 and 25),
 updated_at timestamptz not null default now(),
 foreign key (workspace_id,shipment_id) references public.sl_shipments(workspace_id,id) on delete cascade
);
alter table public.sl_shipment_plans enable row level security;
revoke all on public.sl_shipment_plans from public, anon, authenticated;
grant select on public.sl_shipment_plans to authenticated;
create policy shipment_plan_read on public.sl_shipment_plans for select to authenticated
 using (exists (select from public.sl_shipments s where s.id=shipment_id and s.workspace_id=sl_shipment_plans.workspace_id));

create function public.sl_plan_shipment(shipment uuid, waypoints jsonb, previous timestamptz default null)
returns void language plpgsql security definer set search_path='' as $$
declare s public.sl_shipments; item jsonb; clean jsonb='[]'::jsonb;
begin
 select * into s from public.sl_shipments where id=shipment;
 if s.id is null or auth.uid() is null or not logistics_private.has_role(s.workspace_id,array['admin','dispatcher','operator'])
    or not logistics_private.tool_allowed(s.workspace_id,'cargo') then
    raise exception 'Route planning is unavailable for this shipment';
 end if;
 if s.status in ('Cancelled','Delivered','Returned') then raise exception 'Shipment is closed'; end if;
 if waypoints is null or jsonb_typeof(waypoints)<>'array' or jsonb_array_length(waypoints) not between 2 and 25 then
    raise exception 'Choose 2 to 25 stops';
 end if;
 for item in select * from jsonb_array_elements(waypoints) loop
   if coalesce(length(trim(item->>'name')),0) not between 1 and 200
      or jsonb_typeof(item->'latitude') is distinct from 'number'
      or jsonb_typeof(item->'longitude') is distinct from 'number'
      or (item->>'latitude')::numeric not between -90 and 90
      or (item->>'longitude')::numeric not between -180 and 180 then
      raise exception 'Every stop requires a name and valid coordinates';
   end if;
   clean=clean||jsonb_build_array(jsonb_build_object('name',trim(item->>'name'),'latitude',item->'latitude','longitude',item->'longitude','planned_at',(item->>'planned_at')::timestamptz));
 end loop;
 if previous is null then
    insert into public.sl_shipment_plans(shipment_id,workspace_id,stops) values(shipment,s.workspace_id,clean);
 else
    update public.sl_shipment_plans set stops=clean,updated_at=now() where shipment_id=shipment and updated_at=previous;
    if not found then raise exception 'Route changed. Refresh before editing.'; end if;
 end if;
end $$;
revoke all on function public.sl_plan_shipment(uuid,jsonb,timestamptz) from public,anon;
grant execute on function public.sl_plan_shipment(uuid,jsonb,timestamptz) to authenticated;
create index if not exists sl_location_updates_journey on public.sl_location_updates(shipment_id,created_at);
