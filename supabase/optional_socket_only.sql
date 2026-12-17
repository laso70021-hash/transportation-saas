-- Optional cutover after all writers have switched to /live. This disables legacy GPS writes.
-- Block legacy clients without removing historical records or planned addresses.
begin;
revoke insert, update on public.sl_location_updates from public, anon, authenticated, service_role;
drop policy if exists location_submit on public.sl_location_updates;
drop trigger if exists sl_sync_location on public.sl_location_updates;
create function logistics_private.block_live_coordinates() returns trigger
language plpgsql set search_path='' as $$
begin
  raise exception 'Live driver coordinates belong on the tracking socket';
end $$;
create trigger no_location_logs before insert or update on public.sl_location_updates
for each row execute function logistics_private.block_live_coordinates();
create trigger no_shipment_coordinates before insert or update of latitude,longitude,gps_at on public.sl_shipments
for each row when (new.latitude is not null or new.longitude is not null or new.gps_at is not null)
execute function logistics_private.block_live_coordinates();

commit;
