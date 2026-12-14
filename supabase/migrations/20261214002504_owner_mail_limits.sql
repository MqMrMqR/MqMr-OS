-- Usage is maintained by the inbound mail trigger. Only limit edits advance the revision.
alter table private.inbox_usage add column revision bigint not null default 1;

create function public.inbox_quota()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'messages', messages, 'storedBytes', stored_bytes,
    'messageLimit', message_limit, 'storageMiB', byte_limit / 1048576,
    'revision', revision
  ) from private.inbox_usage where singleton
$$;

create function public.set_inbox_quota(p_messages bigint, p_mib bigint, p_revision bigint)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  current_usage private.inbox_usage%rowtype;
begin
  if p_messages is null or p_messages not between 1 and 9007199254740991
    or p_mib is null or p_mib not between 1 and 8589934591 then
    raise exception 'Invalid limits' using errcode='MQ003';
  end if;
  select * into strict current_usage from private.inbox_usage where singleton for update;
  if p_revision is distinct from current_usage.revision then
    raise exception 'Limits changed' using errcode='MQ004';
  end if;
  if p_messages < current_usage.messages or p_mib * 1048576 < current_usage.stored_bytes then
    raise exception 'Below current usage' using errcode='MQ005';
  end if;
  if (p_messages,p_mib * 1048576) is distinct from (current_usage.message_limit,current_usage.byte_limit) then
    update private.inbox_usage set message_limit=p_messages, byte_limit=p_mib * 1048576,
      revision=revision+1 where singleton;
  end if;
  return public.inbox_quota();
end $$;

create function private.log_inbox_limits() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into public.admin_events(area,event)
  values ('Inbox',format('Limits updated to %s messages and %s MiB',new.message_limit,new.byte_limit / 1048576));
  return null;
end $$;
create trigger inbox_limit_event after update of message_limit,byte_limit on private.inbox_usage
  for each row execute function private.log_inbox_limits();

revoke all on function public.inbox_quota(),public.set_inbox_quota(bigint,bigint,bigint),
  private.log_inbox_limits() from public,anon,authenticated;
grant execute on function public.inbox_quota(),public.set_inbox_quota(bigint,bigint,bigint) to service_role;
