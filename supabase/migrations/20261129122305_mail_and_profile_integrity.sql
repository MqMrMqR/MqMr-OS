alter table public.mail_messages
  add column message_id text,
  add column mail_references text;
alter table public.mail_outbox add column reserved_at timestamptz;

do $draft_key$
begin
  if not exists (select 1 from vault.secrets where name = 'mqr_mail_draft_key_v1') then
    perform vault.create_secret(gen_random_uuid()::text || gen_random_uuid()::text,
      'mqr_mail_draft_key_v1', 'Stable key material for encrypted local Inbox drafts');
  end if;
end;
$draft_key$;

create function public.mail_draft_secret() returns text
language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'mqr_mail_draft_key_v1'
$$;

revoke all on function public.mail_draft_secret() from public, anon, authenticated;
grant execute on function public.mail_draft_secret() to service_role;

create or replace function public.mail_read(p_message_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', m.id, 'direction', m.direction, 'reply_to', m.reply_to, 'recipients', m.recipients,
    'message_id', m.message_id, 'mail_references', m.mail_references, 'provider_id', m.provider_id,
    'text_body', m.text_body, 'html_body', m.html_body,
    'attachments', coalesce(
      (select jsonb_agg(item - 'data' order by ord)
        from jsonb_array_elements(m.attachments) with ordinality as a(item, ord)), '[]'::jsonb))
  from public.mail_messages as m where m.id = p_message_id
$$;

create function private.mail_visible_text(html text) returns text
language sql immutable strict parallel safe set search_path = '' as $$
  select trim(regexp_replace(replace(replace(replace(replace(replace(replace(
    regexp_replace(regexp_replace(html, '<(head|script|style)\y[^>]*>.*?</\1\s*>', ' ', 'gis'),
      '<[^>]*>', ' ', 'g'), '&nbsp;', ' '), '&lt;', '<'), '&gt;', '>'), '&quot;', '"'),
      '&#39;', ''''), '&amp;', '&'), '[[:space:]]+', ' ', 'g'))
$$;

create or replace function private.mail_search_text(subject text, sender text, recipients text[], body text, html text)
returns text language sql immutable strict parallel safe set search_path = '' as $$
  select subject || ' ' || sender || ' ' || array_to_string(recipients, ' ') || ' ' ||
    body || ' ' || private.mail_visible_text(html)
$$;

revoke all on function private.mail_visible_text(text) from public, anon, authenticated;
grant execute on function private.mail_visible_text(text) to service_role;
reindex index public.mail_messages_search_text;

create function public.mail_reserve_send(p_id uuid, p_sender text, p_recipient text, p_hash text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  claim public.mail_outbox%rowtype;
begin
  perform pg_advisory_xact_lock(527177811);
  select * into claim from public.mail_outbox where id = p_id;
  if claim.id is null or (claim.state = 'failed' and claim.request_hash = p_hash and claim.created_at >= now() - interval '23 hours') then
    if (select count(*) from public.mail_outbox where state <> 'failed'
        and coalesce(reserved_at, created_at) >= now() - interval '1 hour') >= 30 then
      return jsonb_build_object('limited', true);
    end if;
    if claim.id is null then
      insert into public.mail_outbox (id, sender, recipient, request_hash)
        values (p_id, p_sender, p_recipient, p_hash) returning * into claim;
    else
      update public.mail_outbox set state = 'pending', reserved_at = now() where id = p_id returning * into claim;
    end if;
  end if;
  return to_jsonb(claim);
end;
$$;

create function public.mail_finalize_send(p_id uuid, p_provider_id text, p_message jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.mail_outbox where id = p_id for update;
  if not found then raise exception 'Outbox entry missing'; end if;
  insert into public.mail_messages
    (provider_id, direction, sender, recipients, subject, text_body, html_body, unread, attachments, message_id, mail_references)
  values ('resend:' || p_provider_id, 'outbound', p_message->>'sender', array[p_message->>'recipient'],
    p_message->>'subject', p_message->>'text', p_message->>'html', false, p_message->'attachments',
    p_message->>'message_id', p_message->>'mail_references')
  on conflict (provider_id) do nothing;
  update public.mail_outbox set provider_id = p_provider_id, state = 'sent' where id = p_id;
end;
$$;

revoke all on function public.mail_reserve_send(uuid, text, text, text), public.mail_finalize_send(uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.mail_reserve_send(uuid, text, text, text), public.mail_finalize_send(uuid, text, jsonb)
  to service_role;

create function public.read_public_profile()
returns table(payload jsonb, revision bigint)
language sql stable security definer set search_path = '' as $$
  select p.payload || jsonb_build_object('links', coalesce((
    select jsonb_object_agg(key, value) from jsonb_each(
      case when jsonb_typeof(p.payload->'links') = 'object' then p.payload->'links' else '{}'::jsonb end
    ) where value->'hidden' is distinct from 'true'::jsonb
  ), '{}'::jsonb)), p.revision
  from public.profile_homepage as p where p.singleton
$$;

revoke all on function public.read_public_profile() from public;
grant execute on function public.read_public_profile() to anon, authenticated;
