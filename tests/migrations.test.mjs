import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const migrations = new URL('../supabase/migrations/', import.meta.url);

test('fresh schema replay, owner-only writes, conflict guard and lazy attachments', async () => {
  const db = new PGlite({ extensions: { pg_trgm, pgcrypto } });
  try {
    // Hosted Supabase creates these roles and Auth objects before project migrations run.
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema extensions;
      create extension pgcrypto with schema extensions;
      grant usage on schema extensions to service_role;
      create schema auth;
      create schema vault;
      create table vault.secrets (id uuid default gen_random_uuid(), name text unique, secret text);
      create function vault.create_secret(value text, name text, description text) returns uuid language sql as
       $$ insert into vault.secrets(name, secret) values ($2, $1) returning id $$;
      create view vault.decrypted_secrets as select name, secret as decrypted_secret from vault.secrets;
      create table auth.users (email text, email_confirmed_at timestamptz, raw_app_meta_data jsonb);
      create function auth.jwt() returns jsonb language sql stable as
       $$ select coalesce(nullif(current_setting('request.jwt.claims',true), ''), '{}')::jsonb $$;
      create function auth.uid() returns uuid language sql stable as
       $$ select (auth.jwt()->>'sub')::uuid $$;
      grant usage on schema auth to anon,authenticated;
    `);
    for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
      await db.exec(readFileSync(new URL(name, migrations), 'utf8'));
    }

    const owner = { sub: '5922fd59-f07a-4ec9-8939-abc615b7c640', email: 'mqmrpc@gmail.com',
      app_metadata: { role: 'admin' }, aal: 'aal2', amr: [{ method: 'password' }, { method: 'totp' }] };
    const setClaims = claims => db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    await db.query(`insert into public.mail_messages(id,provider_id,direction,sender,recipients,text_body,attachments)
      values ($1,'fixture','inbound','sender@example.test',array['mqmr@mqmr.bio'],repeat('a',500) || ' internal billing_95 for الرياض',
      '[{"id":"1","name":"note.txt","data":"aGk="}]'::jsonb)`, [id]);
    await db.exec(`insert into public.mail_messages(provider_id,direction,sender,recipients,html_body,unread,subject)
      values ('html','inbound','billing@example.test',array['other@mqmr.bio'],'<div>Internal <b>billing</b> for جدة</div>',false,'Notice')`);
    await db.exec('set role authenticated');
    await assert.rejects(db.query("select * from public.connect_accounts"), { code: '42501' });
    await assert.rejects(db.query("select public.connect_login('test','test','test')"), { code: '42501' });
    await db.exec('set role service_role');
    for (const role of ['anon','authenticated']) {
      await db.exec('set role ' + role);
      for (const sql of ['select * from public.social_activity',"select public.site_traffic('24h')",
            "select public.record_social_action('discord','copy')"]) {
        await assert.rejects(db.query(sql), { code:'42501' });
      }
    }
    await db.exec('set role service_role');
    for (const role of ['anon','authenticated']) {
      await db.exec('set role ' + role);
      await assert.rejects(db.query('select public.inbox_quota()'), {code:'42501'});
      await assert.rejects(db.query('select public.set_inbox_quota(50,2,1)'), {code:'42501'});
    }
    await db.exec('set role service_role');
    const changeQuota = async (count, storage, revision) => (await db.query(
      'select public.set_inbox_quota($1,$2,$3) as q',[count,storage,revision])).rows[0].q;
    await assert.rejects(changeQuota(1,4,1),{code:'MQ005'});
    await assert.rejects(changeQuota(200,0,1),{code:'MQ003'});
    const saved = await changeQuota(2,8,1);
    assert.equal(saved.revision,2);
    assert.equal(saved.storageMiB,8);
    assert.equal(saved.messageLimit,2);
    assert.equal(saved.messages,2);
    await assert.rejects(changeQuota(300,10,1),{code:'MQ004'});
    assert.equal((await db.query("select public.mail_admit('blocked','test','test',10) status")).rows[0].status,'limited');
    assert.equal((await changeQuota(10000,128,2)).revision,3);
    assert.equal((await db.query("select count(*)::int n from public.admin_events where area='Inbox'")).rows[0].n,2);
    const admit = async (provider, size) => (await db.query(
      "select public.mail_admit($1,'sender@example.test','user@mqmr.bio',$2) status",[provider,size])).rows[0].status;
    assert.equal(await admit('fixture',100),'duplicate');
    assert.equal(await admit('new1',10485760),'accepted');
    assert.equal(await admit('new2',10485760),'accepted');
    assert.equal(await admit('new3',1),'limited');
    assert.equal((await db.query("select deliveries from private.delivery_windows where scope='inbox'")).rows[0].deliveries,2);
    await db.exec('update private.inbox_usage set byte_limit=stored_bytes+1');
    await assert.rejects(db.exec("insert into public.mail_messages(provider_id,direction,sender,recipients) values('too-big','inbound','test','{}')"),{code:'MQ001'});
    assert.equal((await db.query('select messages::int n from private.inbox_usage')).rows[0].n,2);
    await db.exec('update private.inbox_usage set byte_limit=134217728');
    const login = async password => (await db.query("select public.connect_login('guest@example.test',$1,repeat('a',64)) ok", [password])).rows[0].ok;
    const account = (await db.query("select public.connect_password('guest@example.test','temporary password') id")).rows[0].id;
    assert.equal(await login('temporary password'), true);
    assert.equal((await db.query("select public.admin_summary()->>'active' as active")).rows[0].active,'1');
    assert.equal((await db.query("select count(*)::int as n from public.admin_events where area='Connect'")).rows[0].n,1);
    await db.exec("select public.record_home_view(); select public.record_home_view()");
    await db.exec("select public.record_social_action('discord','copy'); select public.record_social_action('discord','copy'); select public.record_social_action('github','open')");
    await db.exec("insert into public.social_activity values(now()-interval '3 days','github','open',5),(now()-interval '40 days','github','open',7)");
    await assert.rejects(db.query("select public.record_social_action('github','copy')"),{code:'23514'});
    for (const [range, count] of [['24h',24], ['7d',7], ['30d',30]]) {
      const chart = (await db.query('select public.site_traffic($1) stats',[range])).rows[0].stats;
      assert.equal(chart.points.length, count);
      assert.equal(chart.total, 2);
      assert.equal(chart.social.find(row=>row.platform==='discord').period,2);
      const git=chart.social.find(row=>row.platform==='github');
      assert.equal(git.total,13);
      assert.equal(git.period,range==='24h'?1:6);
      assert.equal(chart.points.at(-1).views, 2);
    }
    await db.query("insert into public.connect_files(account_id,object_key,share_only,link_hash,link_until,max_downloads) values($1,'file',true,'link',now()+interval '1 hour',2)",[account]);
    const claim = async link => (await db.query("select public.connect_claim($1,'file',repeat('a',64),$2) ok",[account,link])).rows[0].ok;
    assert.equal(await claim(null),false);
    const reserveGuest = async () => (await db.query(
      "select public.connect_reserve($1,'file',repeat('a',64),'link') lease",[account])).rows[0].lease;
    const finish = async (lease,success) => (await db.query(
      'select public.connect_finish($1,$2,$3) ok',[account,lease,success])).rows[0].ok;
    const transfer = async (step,value=null) => (await db.query(
      "select public.connect_delivery_step($1,'file',repeat('a',64),'link',$2,$3,$4) value",
      [account,id,step,value])).rows[0].value;
    assert.equal(await transfer('begin'),'ready');
    const material=await transfer('source','1'.repeat(64));
    assert.equal(Buffer.from(material,'base64').length,44);
    assert.equal(await transfer('source','2'.repeat(64)),null);
    assert.equal(await transfer('seal','3'.repeat(64)),'sealed');
    assert.equal(await transfer('confirm','4'.repeat(64)),null);
    assert.equal(await transfer('begin'),'ready');
    assert.equal(await transfer('source','1'.repeat(64)),material);
    assert.equal((await db.query("select downloads from public.connect_accounts")).rows[0].downloads,0);
    assert.equal(await transfer('confirm','3'.repeat(64)),material);
    assert.equal(await transfer('confirm','3'.repeat(64)),material);
    assert.equal(await transfer('begin'),null);
    assert.equal((await db.query("select downloads from public.connect_accounts")).rows[0].downloads,1);
    await db.exec("select public.record_site_failure('mail',502); select public.record_site_failure('mail',502)");
    assert.equal((await db.query("select public.site_health() as health")).rows[0].health.errors[0].events,2);
    await db.exec("delete from public.connect_history; update public.connect_accounts set downloads=0; update public.connect_files set downloads=0,link_hash='link',link_until=now()+interval '1 hour'");
    const first = await reserveGuest();
    assert.ok(first);
    assert.equal(await reserveGuest(),null);
    assert.equal(await finish(first,false),false);
    const retry = await reserveGuest();
    assert.ok(retry);
    await db.exec("update private.connect_leases set deadline=now()-interval '1 minute'");
    const fresh = await reserveGuest();
    assert.ok(fresh);
    assert.equal(await finish(retry,true),false);
    assert.equal(await finish(fresh,true),true);
    assert.equal(await finish(fresh,true),false);
    assert.equal(await reserveGuest(),null);
    assert.equal(await claim('link'),false);
    await db.exec("update public.connect_files set share_only=false,valid_until=now()-interval '1 second'");
    assert.equal(await claim(null),false);
    await db.exec("update public.connect_files set valid_until=null; update public.connect_accounts set max_downloads=1");
    assert.equal(await claim(null),false);
    await db.exec("update public.connect_accounts set max_downloads=null");
    assert.equal(await claim(null),true);
    assert.equal(await claim(null),false);
    assert.equal((await db.query("select * from public.connect_history")).rows.length,2);
    await db.exec("update public.connect_accounts set valid_until=now()-interval '1 hour'");
    assert.equal(await login('temporary password'),false);
    await db.exec("update public.connect_accounts set valid_until=null");
    await db.exec(`reset role;
      insert into public.mail_messages(provider_id,direction,sender,recipients,subject,message_id,mail_references)
      values ('t1','inbound','sender@example.test','{}','Same','<t1@test>',null),
             ('t2','inbound','sender@example.test','{}','Same','<t2@test>','<t1@test>'),
             ('t3','inbound','sender@example.test','{}','Same','<t3@test>','<t2@test>'),
             ('t4','inbound','sender@example.test','{}','Same',null,null);
      set role service_role;`);
    assert.equal((await db.query("select * from public.mail_timeline((select id from public.mail_messages where provider_id='t1'))")).rows.length,3);
    await db.exec("reset role; delete from public.mail_messages where provider_id in ('t1','t2','t3','t4'); set role service_role");
    await db.query("select public.connect_password('', 'rotated password', $1)", [account]);
    assert.equal((await db.query("select session_hash from public.connect_accounts")).rows[0].session_hash, null);
    for (let i = 0; i < 5; i++) assert.equal(await login('temporary password'), false);
    assert.equal(await login('rotated password'), true);
    await db.exec('set role authenticated');
    await setClaims({ ...owner, aal: 'aal1', amr: [{ method: 'password' }] });
    await assert.rejects(db.query("insert into public.profile_homepage(payload) values ('{}')"), { code: '42501' });
    await setClaims(owner);
    await db.exec("insert into public.profile_homepage(payload) values ('{}')");
    assert.equal((await db.query("update public.profile_homepage set payload='{\"name\":\"New\"}' where revision=1 returning revision")).rows[0].revision, 2);
    assert.equal((await db.query("update public.profile_homepage set payload='{}' where revision=1 returning revision")).rows.length, 0);
    await assert.rejects(db.query('select public.mail_read($1)', [id]), { code: '42501' });
    await assert.rejects(db.query("select * from public.mail_search('ALL','{}')"), { code: '42501' });
    await assert.rejects(db.query('select * from public.site_content'), { code: '42501' });
    await assert.rejects(db.query('select * from public.device_sessions'), { code: '42501' });
    await assert.rejects(db.query('select public.mail_draft_secret()'), { code: '42501' });
    await db.query("update public.profile_homepage set payload=jsonb_build_object('photo', repeat('a', 24000))");
    await assert.rejects(db.query("update public.profile_homepage set payload=jsonb_build_object('photo', repeat('a', 128000))"), { code: '23514' });
    await db.query("update public.profile_homepage set payload=$1", [JSON.stringify({
      name: 'New', links: { github: { hidden: true, href: 'https://github.com/hidden-fixture' }, x: { href: 'https://x.com/test' } }
    })]);
    await db.exec('set role anon');
    await assert.rejects(db.query('select public.mail_draft_secret()'), { code: '42501' });
    await assert.rejects(db.query('select payload from public.profile_homepage'), { code: '42501' });
    assert.deepEqual((await db.query('select payload from public.read_public_profile()')).rows[0].payload,
      { name: 'New', links: { x: { href: 'https://x.com/test' } } });
    await assert.rejects(db.query('select * from public.device_sessions'), { code: '42501' });
    await db.exec('set role service_role');
    assert.equal((await db.query('select length(public.mail_draft_secret()) as size')).rows[0].size, 72);
    await db.query("insert into public.device_sessions(cookie_hash, credentials, label, expires_at) values (repeat('a',64),'sealed','Test browser',now()+interval '14 days')");
    assert.equal((await db.query('select label from public.device_sessions')).rows[0].label, 'Test browser');
    const detail = await db.query('select public.mail_read($1) as message', [id]);
    assert.deepEqual(detail.rows[0].message.attachments, [{ id: '1', name: 'note.txt' }]);
    const file = await db.query("select public.mail_attachment($1,'1') as data", [id]);
    assert.equal(file.rows[0].data, 'aGk=');
    assert.equal((await db.query('select length(body_preview) as length from public.mail_messages where id=$1', [id])).rows[0].length, 150);
    const search = async (filters, cursor = []) => (await db.query("select * from public.mail_search('ALL',$1,$2,$3)", [JSON.stringify(filters), cursor[0] ?? null, cursor[1] ?? null])).rows;
    const rows = await search({ terms: ['BILLING_95', 'الرياض'], from: 'sender@', to: 'mqmr@', attachments: true, unread: true });
    assert.deepEqual(rows.map(row => row.id), [id]);
    assert.match(rows[0].body_preview,/billing_95/);
    assert.equal((await search({ terms: ['billing%95'] })).length, 0);
    assert.equal((await search({ terms: ['billing', 'جدة'], unread: false }))[0].subject, 'Notice');
    assert.equal((await search({ terms: ['billing'], before: '2000-01-01T00:00:00Z' })).length, 0);
    const ordered = await search({ terms: ['billing'] });
    assert.equal(ordered.length, 2);
    assert.deepEqual((await search({ terms: ['billing'] }, [ordered[0].created_at, ordered[0].id])).map(row => row.id), [ordered[1].id]);
    await db.exec('reset role');
    await db.query("update public.mail_messages set html_body='<style>search-hidden</style><p>visible &amp; formatted</p>' where id=$1", [id]);
    await db.exec('set role service_role');
    assert.deepEqual((await search({ terms: ['visible & formatted'] })).map(row => row.id), [id]);
    assert.equal((await search({ terms: ['search-hidden'] })).length, 0);
    await db.query("update public.mail_messages set text_body=repeat('a',40000)||' end-of-long-body' where id=$1",[id]);
    assert.deepEqual((await search({terms:['end-of-long-body']})).map(row=>row.id),[id]);
    const reserve = uuid => db.query("select public.mail_reserve_send($1,'sender','recipient','fixture') as claim", [uuid]);
    const sendId = crypto.randomUUID();
    assert.equal((await reserve(sendId)).rows[0].claim.state, 'pending');
    const sent = { sender: 'sender', recipient: 'recipient', subject: 'Sent', text: 'Body', html: '', attachments: [] };
    for (let i = 0; i < 2; i++) {
      await db.query("select public.mail_finalize_send($1, 'receipt', $2)", [sendId, JSON.stringify(sent)]);
    }
    assert.equal((await reserve(sendId)).rows[0].claim.state, 'sent');
    assert.equal((await db.query("select count(*)::int as count from public.mail_messages where provider_id='resend:receipt'")).rows[0].count, 1);
    for (let i = 1; i < 30; i++) assert.equal((await reserve(crypto.randomUUID())).rows[0].claim.state, 'pending');
    assert.deepEqual((await reserve(crypto.randomUUID())).rows[0].claim, { limited: true });
  } finally {
    await db.close();
  }
});
