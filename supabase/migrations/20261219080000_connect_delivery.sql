alter table public.connect_accounts add column welcome text not null default '' check (length(welcome)<=400);

-- A short-lived receipt per guest. Only service_role can operate on it.
create table private.connect_delivery (
  account_id uuid primary key references public.connect_accounts on delete cascade,
  attempt uuid not null, object_key text not null, session_hash text not null, link_hash text,
  material text not null, source_hash text, receipt text, completed boolean not null default false,
  deadline timestamptz not null
);
revoke all on private.connect_delivery from public,anon,authenticated;
grant select,insert,update,delete on private.connect_delivery to service_role;

create function public.connect_delivery_step(p_id uuid,p_key text,p_session text,p_link text,
 p_attempt uuid,p_step text,p_value text default null)
returns text language plpgsql security invoker set search_path='' as $$
declare
  a public.connect_accounts%rowtype;
  d private.connect_delivery%rowtype;
  lease uuid;
  secret text;
begin
  select * into a from public.connect_accounts where id=p_id for update;
  if not found or not a.enabled or a.valid_until<=now() or a.expires_at is null or a.expires_at<=now()
    or p_session is null or a.session_hash is distinct from p_session then return null; end if;
  delete from private.connect_delivery where account_id=p_id and deadline<=now();
  select * into d from private.connect_delivery where account_id=p_id for update;
  if p_step='begin' then
    -- Reuse the existing policy checks. Reserve only during this transaction.
    lease := public.connect_reserve(p_id,p_key,p_session,p_link);
    if lease is null then return null; end if;
    perform public.connect_finish(p_id,lease,false);
    if d.attempt=p_attempt then
      if d.completed or d.session_hash<>p_session or d.object_key<>p_key or d.link_hash is distinct from p_link then return null; end if;
      return 'ready';
    end if;
    secret := encode(extensions.gen_random_bytes(44),'base64');
    delete from private.connect_delivery where account_id=p_id;
    insert into private.connect_delivery(account_id,attempt,object_key,session_hash,link_hash,material,deadline)
      values(p_id,p_attempt,p_key,p_session,p_link,secret,now()+interval '15 minutes');
    return 'ready';
  end if;
  if d.attempt is distinct from p_attempt or d.session_hash<>p_session or d.object_key<>p_key
    or d.link_hash is distinct from p_link or p_value is null or length(p_value)<>64 then return null; end if;
  if p_step='source' and not d.completed then
    -- The same key and IV must never encrypt different bytes on a retry.
    if d.source_hash is not null and d.source_hash<>p_value then return null; end if;
    update private.connect_delivery set source_hash=p_value where account_id=p_id;
    return d.material;
  elsif p_step='seal' and not d.completed and d.source_hash is not null then
    update private.connect_delivery set receipt=p_value where account_id=p_id;
    return 'sealed';
  elsif p_step='confirm' and d.receipt=p_value then
    if not d.completed then
      if public.connect_claim(p_id,p_key,p_session,p_link) is not true then return null; end if;
      update private.connect_delivery set completed=true,deadline=now()+interval '5 minutes' where account_id=p_id;
    end if;
    return d.material;
  end if;
  return null;
end $$;
revoke all on function public.connect_delivery_step(uuid,text,text,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.connect_delivery_step(uuid,text,text,text,uuid,text,text) to service_role;

-- Bounded, coarse operational telemetry. Never store URLs, user IDs, payloads or error strings.
create table private.site_failures (
  stamp timestamptz, area text, code integer, events bigint not null default 1,
  primary key(stamp,area,code)
);
revoke all on private.site_failures from public,anon,authenticated;
grant select,insert,update,delete on private.site_failures to service_role;
create function public.record_site_failure(p_area text,p_code integer)
returns void language plpgsql security invoker set search_path='' as $$
begin
  if p_code not between 500 and 599 or p_area not in ('mail','connect','connect-admin','profile','profile-settings','devices','social','view','status','remember','lock','revoke','capability') then return; end if;
  delete from private.site_failures where stamp<now()-interval '14 days';
  insert into private.site_failures as s(stamp,area,code) values(date_trunc('minute',now()),p_area,p_code)
    on conflict(stamp,area,code) do update set events=s.events+1;
end $$;
create function public.site_health()
returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('inbound',(select max(created_at) from public.mail_messages where direction='inbound'),
 'outbound',(select max(created_at) from public.mail_messages where direction='outbound'),
 'errors',coalesce((select jsonb_agg(f order by stamp desc) from
   (select * from private.site_failures where stamp>now()-interval '14 days' order by stamp desc limit 60) f),'[]'::jsonb))
$$;
revoke all on function public.record_site_failure(text,integer),public.site_health() from public,anon,authenticated;
grant execute on function public.record_site_failure(text,integer),public.site_health() to service_role;
