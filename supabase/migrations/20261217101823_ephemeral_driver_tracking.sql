begin;
-- Authorize a socket from the caller's JWT and existing RLS. No GPS payload is accepted.
create function public.sl_live_access(kind text, scope_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
select case
 when auth.uid() is null then null
 when kind='driver' then (
  select jsonb_build_object('workspace',d.workspace_id,'driver',d.id,'available',d.status='available')
  from public.sl_drivers d join public.sl_workspaces w on w.id=d.workspace_id
  where d.user_id=auth.uid() and d.workspace_id=scope_id and d.status in ('available','assigned') and w.status='active')
 when kind='watch' then (
  select jsonb_build_object('workspace',s.workspace_id,'driver',s.driver_id)
  from public.sl_shipments s join public.sl_workspaces w on w.id=s.workspace_id
  where s.id=scope_id and s.status not in ('Delivered','Cancelled','Returned') and w.status='active'
  and s.driver_id is not null and (
   exists(select from public.sl_pickups p where p.shipment_id=s.id and p.driver_id=s.driver_id and p.status in ('scheduled','accepted'))
   or exists(select from public.sl_delivery_tasks t where t.shipment_id=s.id and t.driver_id=s.driver_id and t.status in ('assigned','accepted','out_for_delivery'))))
 when kind='dispatch' and logistics_private.has_role(scope_id,array['admin','operator','dispatcher'])
  and logistics_private.tool_allowed(scope_id,'cargo') and logistics_private.tool_allowed(scope_id,'fleet')
  and exists(select from public.sl_workspaces where id=scope_id and status='active')
  then jsonb_build_object('workspace',scope_id)
end $$;
revoke all on function public.sl_live_access(text,uuid) from public,anon;
grant execute on function public.sl_live_access(text,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
