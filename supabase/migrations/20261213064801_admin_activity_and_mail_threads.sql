-- Store event labels only, never profile contents, addresses, credentials or link tokens.
create table public.admin_events (
  id bigint generated always as identity primary key,
  happened_at timestamptz not null default clock_timestamp(),
  area text not null,
  event text not null
);
alter table public.admin_events enable row level security;
revoke all on public.admin_events from public, anon, authenticated;
grant select on public.admin_events to service_role;
create policy admin_events_service on public.admin_events for select to service_role using (true);

-- A profile edit can run as authenticated. The trigger alone may append to this log.
create function private.record_admin_event() returns trigger language plpgsql security definer set search_path='' as $$
declare
  area_name text := 'Connect';
  label text;
begin
  case tg_table_name
    when 'profile_homepage' then
      area_name := 'Profile';
      label := 'Published revision ' || new.revision;
    when 'connect_accounts' then
      if tg_op='INSERT' then label := 'Guest created';
      elsif old.enabled is distinct from new.enabled then label := case when new.enabled then 'Guest enabled' else 'Guest disabled' end;
      elsif old.password_hash is distinct from new.password_hash then label := 'Guest password changed';
      elsif (old.valid_until,old.max_downloads) is distinct from (new.valid_until,new.max_downloads) then label := 'Account limits updated';
      end if;
    when 'connect_files' then
      if new.removed then label := 'File removed';
      elsif new.link_hash is not null and (tg_op='INSERT' or old.link_hash is distinct from new.link_hash) then label := 'One-time link created';
      elsif tg_op='INSERT' then label := 'File access configured';
      elsif old.downloads = new.downloads and old.link_hash is distinct from new.link_hash then label := 'One-time link revoked';
      elsif (old.valid_until,old.max_downloads,old.share_only) is distinct from (new.valid_until,new.max_downloads,new.share_only) then label := 'File limits updated';
      end if;
    when 'connect_history' then label := case when new.via_link then 'One-time download started' else 'Download started' end;
    when 'device_sessions' then
      area_name := 'Security';
      label := case when tg_op='INSERT' then 'Device remembered' else 'Device session removed' end;
  end case;
  if label is not null then
    insert into public.admin_events(area,event) values(area_name,label);
  end if;
  return null;
end $$;
revoke all on function private.record_admin_event() from public,anon,authenticated;
create trigger profile_event after insert or update on public.profile_homepage for each row execute function private.record_admin_event();
create trigger guest_event after insert or update of enabled,password_hash,valid_until,max_downloads on public.connect_accounts for each row execute function private.record_admin_event();
create trigger file_event after insert or update on public.connect_files for each row execute function private.record_admin_event();
create trigger transfer_event after insert on public.connect_history for each row execute function private.record_admin_event();
create trigger session_event after insert or delete on public.device_sessions for each row execute function private.record_admin_event();

create function public.admin_summary() returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'views',(select coalesce(sum(views),0) from public.home_views),
    'downloads',(select count(*) from public.connect_history),
    'active',(select count(*) from public.connect_accounts where enabled and (valid_until is null or valid_until>now())),
    'accounts',(select count(*) from public.connect_accounts),
    'events',coalesce((select jsonb_agg(t order by t.id desc) from
      (select id,happened_at,area,event from public.admin_events order by id desc limit 100) t),'[]'::jsonb)
  )
$$;

-- Only join messages connected through their Message-ID / References headers.
create function public.mail_timeline(p_id uuid)
returns table(id uuid, "from" text, "to" text, subject text, snippet text, unread boolean, starred boolean, date timestamptz)
language sql stable security invoker set search_path='' as $$
  with recursive headers as materialized (
    select m.id, array_remove(array_append(regexp_split_to_array(trim(coalesce(m.mail_references,'')), '[[:space:]]+'),
      nullif(m.message_id,'')), '') as refs
    from public.mail_messages m where m.trash=(select s.trash from public.mail_messages s where s.id=p_id)
  ), chain as (
    select * from headers where headers.id=p_id
    union
    select h.* from headers h join chain c on h.refs && c.refs
  )
  select m.id,m.sender,array_to_string(m.recipients,', '),m.subject,m.body_preview,m.unread,m.starred,m.created_at
  from public.mail_messages m join chain on m.id=chain.id
  order by m.created_at desc,m.id desc limit 100
$$;
revoke all on function public.admin_summary(),public.mail_timeline(uuid) from public,anon,authenticated;
grant execute on function public.admin_summary(),public.mail_timeline(uuid) to service_role;
