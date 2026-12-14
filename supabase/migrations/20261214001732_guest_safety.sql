-- Only the rate-limited proxy can initiate guest logins. Do equal password
-- work for unknown accounts, without holding the account lock during bcrypt.
create or replace function public.connect_login(p_email text, p_password text, p_hash text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  account public.connect_accounts%rowtype;
  verified text;
begin
  if p_password is null or octet_length(p_password) > 72 or p_hash is null
      or p_hash !~ '^[a-f0-9]{64}$' then return false; end if;
  select * into account from public.connect_accounts where email = p_email;
  verified := extensions.crypt(p_password, coalesce(account.password_hash, extensions.gen_salt('bf', 11)));
  if account.id is null or verified is distinct from account.password_hash then return false; end if;
  update public.connect_accounts set last_login = now(), session_hash = p_hash,
    expires_at = now() + interval '1 hour', failed = 0, retry_at = null
    where id = account.id and enabled and password_hash = account.password_hash
      and (valid_until is null or valid_until > clock_timestamp());
  return found;
end $$;

-- At most one storage read in flight per guest. A crashed worker cannot
-- permanently consume quota or invalidate a one-time link.
create table private.connect_leases (
  account_id uuid primary key references public.connect_accounts on delete cascade,
  lease_id uuid not null,
  object_key text not null,
  session_hash text not null,
  link_hash text,
  deadline timestamptz not null
);
revoke all on private.connect_leases from public, anon, authenticated;
grant select, insert, update, delete on private.connect_leases to service_role;

create function public.connect_reserve(p_id uuid, p_key text, p_session text, p_link text)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  a public.connect_accounts%rowtype;
  f public.connect_files%rowtype;
  reservation uuid := gen_random_uuid();
begin
  select * into a from public.connect_accounts where id=p_id for update;
  if not found or not a.enabled or a.valid_until <= now() or a.downloads >= a.max_downloads
    or p_session is null or a.session_hash is distinct from p_session
    or a.expires_at is null or a.expires_at <= now() then return null; end if;
  if exists (select 1 from private.connect_leases where account_id=p_id and deadline > now()) then
    return null;
  end if;
  select * into f from public.connect_files where account_id=p_id and object_key=p_key for update;
  if not found then
    -- Files uploaded before file policies were introduced have no rule.
    if p_link is not null or not exists (select 1 from storage.objects
        where bucket_id='connect-files' and name=p_id::text || '/' || p_key) then return null; end if;
  elsif f.removed or f.valid_until <= now() or f.downloads >= f.max_downloads
     or (p_link is null and f.share_only)
     or (p_link is not null and (f.link_hash is distinct from p_link
        or f.link_until is null or f.link_until <= now())) then
    return null;
  end if;
  insert into private.connect_leases values(p_id,reservation,p_key,p_session,p_link,now()+interval '90 seconds')
    on conflict(account_id) do update set lease_id=excluded.lease_id,object_key=excluded.object_key,
      session_hash=excluded.session_hash,link_hash=excluded.link_hash,deadline=excluded.deadline;
  return reservation;
end $$;

create function public.connect_finish(p_id uuid, p_lease uuid, p_success boolean)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  lease private.connect_leases%rowtype;
begin
  perform 1 from public.connect_accounts where id=p_id for update;
  delete from private.connect_leases where account_id=p_id and lease_id=p_lease returning * into lease;
  if not found or lease.deadline <= now() or p_success is not true then return false; end if;
  -- Recheck the live session, limits and link in case the owner revoked them during the read.
  return public.connect_claim(p_id,lease.object_key,lease.session_hash,lease.link_hash);
end $$;

revoke all on function public.connect_reserve(uuid,text,text,text),public.connect_finish(uuid,uuid,boolean)
  from public,anon,authenticated;
grant execute on function public.connect_reserve(uuid,text,text,text),public.connect_finish(uuid,uuid,boolean)
  to service_role;
