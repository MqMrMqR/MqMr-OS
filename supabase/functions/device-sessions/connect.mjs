const bucket = 'connect-files';
const limit = 25 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function validName(name) {
  return typeof name === 'string' && name.trim() && name !== '.' && name !== '..' &&
    !/[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name) && encoder.encode(name).length <= 240;
}

function fileName(key) {
  if (typeof key !== 'string' || !uuid.test(key.slice(0, 36)) || key[36] !== '_' ||
      !/^[A-Za-z0-9_-]{1,320}$/.test(key.slice(37))) return null;
  try {
    const name = decoder.decode(Uint8Array.from(atob(key.slice(37).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)));
    return validName(name) ? name : null;
  } catch { return null; }
}

function result({ data, error }) {
  if (error) throw new Error('Connect request failed');
  return data;
}

async function ensureBucket(storage) {
  let existing = await storage.getBucket(bucket);
  if (existing.error) {
    const created = await storage.createBucket(bucket, { public: false, fileSizeLimit: limit });
    if (!created.error) return;
    existing = await storage.getBucket(bucket);
  }
  if (result(existing)?.public !== false) throw new Error('Expected private storage');
}

export async function connect(db, body, admin, hash, json, ownerEmail) {
  const { op, password, key } = body;
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const bad = () => json({ error: 'Invalid request.' }, 400);
  const denied = () => json({ error: 'Session expired. Sign in again.' }, 401);
  const accounts = () => db.from('connect_accounts');
  const rules = () => db.from('connect_files');
  const expired = time => time && Date.parse(time) <= Date.now();
  const exhausted = row => row.max_downloads != null && row.downloads >= row.max_downloads;
  const settings = { valid_until: body.until || null, max_downloads: body.max ?? null };
  if (admin && ((settings.valid_until && (typeof body.until !== 'string' || !Number.isFinite(Date.parse(body.until)))) ||
      (settings.max_downloads !== null && (!Number.isSafeInteger(body.max) || body.max < 1 || body.max > 1000000)))) return bad();
  let id, digest, account, linkHash = null;

  if (admin) {
    if (op === 'inbox-quota') return json(result(await db.rpc('inbox_quota')));
    if (op === 'set-inbox-quota') {
      const {messageLimit, storageMiB, revision} = body;
      if (![messageLimit, storageMiB, revision].every(value => Number.isSafeInteger(value) && value > 0)
          || !Number.isSafeInteger(storageMiB * 1048576)) return bad();
      const saved = await db.rpc('set_inbox_quota', {
        p_messages: messageLimit, p_mib: storageMiB, p_revision: revision
      });
      if (saved.error?.code === 'MQ004') return json({error:'Limits changed in another tab. Refresh to review them.'},409);
      if (saved.error?.code === 'MQ005') return json({error:'Usage has increased. Refresh and choose higher limits.'},409);
      return json(result(saved));
    }
    if (op === 'health') {
      const [stats,storage] = await Promise.all([db.rpc('site_health'),db.storage.getBucket(bucket).catch(()=>null)]);
      return json({...result(stats),storage:storage?.data?.public===false});
    }
    if (op === 'overview') return json(result(await db.rpc('admin_summary')));
    if (op === 'timeline') {
      if (typeof body.id !== 'string' || !uuid.test(body.id)) return bad();
      return json({ messages: result(await db.rpc('mail_timeline', { p_id: body.id })) });
    }
    if (op === 'traffic') {
      if (!['24h','7d','30d'].includes(body.range)) return bad();
      return json(result(await db.rpc('site_traffic', { p_range: body.range })));
    }
    if (op === 'accounts') {
      await ensureBucket(db.storage);
      return json({ accounts: result(await accounts().select('id,email,enabled,last_login,valid_until,max_downloads,downloads,welcome').order('email')) });
    }
    if (op === 'create' || op === 'reset') {
      if (op === 'create' && (email === ownerEmail || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
        return json({ error: 'Choose a valid guest email.' }, 400);
      }
      if (op === 'reset' && (typeof body.id !== 'string' || !uuid.test(body.id))) return bad();
      if (typeof password !== 'string' || Array.from(password.trim()).length < 12 ||
          encoder.encode(password).length > 72 || password.includes('\0')) {
        return json({ error: 'Use at least 12 characters, up to 72 bytes.' }, 400);
      }
      const saved = await db.rpc('connect_password', { p_email: email, p_password: password, p_id: op === 'create' ? null : body.id });
      if (saved.error?.code === '23505') return json({ error: 'This account already exists.' }, 409);
      const account = result(saved);
      return account ? json({ id: account }) : bad();
    }
    id = body.id;
    if (typeof id !== 'string' || !uuid.test(id)) return bad();
    if (op === 'welcome') {
      if (typeof body.message !== 'string' || body.message.length > 400) return bad();
      result(await accounts().update({welcome:body.message.trim()}).eq('id',id).select('id').single());
      return json({ok:true});
    }
    if (op === 'account-policy') {
      if (expired(settings.valid_until)) Object.assign(settings, { session_hash: null, expires_at: null });
      result(await accounts().update(settings).eq('id', id).select('id').single());
      return json({ ok: true });
    }
    if (op === 'toggle' && typeof body.enabled === 'boolean') {
      result(await accounts().update({ enabled: body.enabled, session_hash: null, expires_at: null }).eq('id', id).select('id').single());
      return json({ ok: true });
    }
    if (!result(await accounts().select('id').eq('id', id).maybeSingle())) return bad();
  } else {
    if (op === 'login') {
      const token = crypto.randomUUID() + crypto.randomUUID();
      const valid = email.length <= 254 && email !== ownerEmail && typeof password === 'string' &&
        !password.includes('\0') && encoder.encode(password).length <= 72 &&
        result(await db.rpc('connect_login', { p_email: email, p_password: password, p_hash: await hash(token) }));
      if (!valid) return json({ error: 'Check your credentials or try again later.' }, 401);
      await ensureBucket(db.storage);
      return json({ token });
    }
    if (typeof body.token !== 'string' || body.token.length !== 72) return denied();
    digest = await hash(body.token);
    if (op === 'logout') {
      result(await accounts().update({ session_hash: null, expires_at: null }).eq('session_hash', digest));
      return json({ ok: true });
    }
    // Never use a folder or account id supplied by a guest.
    account = result(await accounts().select('id,valid_until,downloads,max_downloads,welcome').eq('session_hash', digest).eq('enabled', true)
      .gt('expires_at', new Date().toISOString()).maybeSingle());
    if (!account || expired(account.valid_until)) return denied();
    id = account.id;
    if (!['list','transfer','confirm','resolve'].includes(op)) return bad();
    if (body.share != null) {
      if (typeof body.share !== 'string' || body.share.length !== 72) return bad();
      linkHash = await hash(body.share);
    }
  }

  const files = db.storage.from(bucket);
  if (op === 'list' || op === 'resolve') {
    if (op === 'resolve' && !linkHash) return bad();
    const history = admin ? result(await db.from('connect_history').select('object_key,started_at,via_link')
      .eq('account_id', id).order('started_at', { ascending: false }).limit(50))
      .map(item => ({ name: fileName(item.object_key), date: item.started_at, share: item.via_link })) : undefined;
    const items = [];
    for (let offset = 0; ; offset += 100) {
      const page = result(await files.list(id, { limit: 100, offset, sortBy: { column: 'created_at', order: 'desc' } }));
      const policies = new Map();
      for (let index = 0; index < page.length; index += 12) {
        const keys = page.slice(index, index + 12).map(item => item.name).filter(fileName);
        if (keys.length) for (const rule of result(await rules().select('*').eq('account_id', id).in('object_key', keys))) {
          policies.set(rule.object_key, rule);
        }
      }
      for (const item of page) {
        const name = fileName(item.name);
        const rule = policies.get(item.name) || {};
        if (!name || rule.removed) continue;
        if (linkHash && (rule.link_hash !== linkHash || !rule.link_until || expired(rule.link_until))) continue;
        if (!admin && rule.share_only && !linkHash) continue;
        const reason = expired(rule.valid_until) ? 'Expired' : exhausted(rule) || (!admin && exhausted(account)) ? 'Limit reached' : '';
        items.push({ key: item.name, name, size: item.metadata?.size, created: item.created_at, reason,
          until: rule.valid_until, max: rule.max_downloads, count: rule.downloads || 0,
          ...(admin ? { shareOnly: rule.share_only, linkUntil: rule.link_until } : {}) });
      }
      if (page.length < 100) break;
    }
    return json({ files: items, history, welcome: account?.welcome });
  }
  if (admin && op === 'upload') {
    if (!validName(body.name) || !Number.isSafeInteger(body.size) || body.size < 1 || body.size > limit) {
      return json({ error: 'Choose a nonempty file up to 25 MB with a shorter name.' }, 400);
    }
    const encoded = btoa(String.fromCharCode(...encoder.encode(body.name))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const path = id + '/' + crypto.randomUUID() + '_' + encoded;
    const url = result(await files.createSignedUploadUrl(path)).signedUrl;
    result(await rules().insert({ account_id: id, object_key: path.split('/')[1], ...settings, share_only: body.shareOnly === true }));
    return json({ url });
  }
  const name = fileName(key);
  if (!name) return bad();
  const path = id + '/' + key;
  if (!admin && (op === 'transfer' || op === 'confirm')) {
    const unavailable = () => json({error:'Transfer expired or replaced. Refresh to check the file.'},409);
    if (typeof body.attempt !== 'string' || !uuid.test(body.attempt)) return bad();
    const step = async (p_step,p_value=null) => result(await db.rpc('connect_delivery_step',{
      p_id:id,p_key:key,p_session:digest,p_link:linkHash,p_attempt:body.attempt,p_step,p_value
    }));
    if (op==='confirm') {
      if (typeof body.receipt!=='string' || !/^[a-f0-9]{64}$/.test(body.receipt)) return bad();
      const material = await step('confirm',body.receipt);
      return material ? json({material}) : unavailable();
    }
    if (!Number.isSafeInteger(body.offset) || body.offset<0 || body.offset>limit+16) return bad();
    if (!await step('begin')) return unavailable();
    const file = await files.download(path);
    if (!file.data || file.error) return json({error:'File not found.'},404);
    if (file.data.size>limit || body.offset>=file.data.size+16) return bad();
    const bytes = await file.data.arrayBuffer();
    const checksum = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),
      byte=>byte.toString(16).padStart(2,'0')).join('');
    const material = await step('source',await checksum(bytes));
    if (!material) return unavailable();
    const raw = Uint8Array.from(atob(material),c=>c.charCodeAt(0));
    const aes = await crypto.subtle.importKey('raw',raw.slice(0,32),'AES-GCM',false,['encrypt']);
    const sealed = await crypto.subtle.encrypt({name:'AES-GCM',iv:raw.slice(32)},aes,bytes);
    if (!await step('seal',await checksum(sealed))) return unavailable();
    return new Response(new Uint8Array(sealed,body.offset), {headers:{
      'Content-Type':'application/octet-stream','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'
    }});
  }
  const target = { account_id: id, object_key: key };
  if (admin && op === 'file-policy') {
    result(await rules().upsert({ ...target, ...settings, share_only: body.shareOnly === true }, { defaultToNull: false }));
    return json({ ok: true });
  }
  if (admin && (op === 'share' || op === 'revoke-share')) {
    const share = op === 'share' ? crypto.randomUUID() + crypto.randomUUID() : null;
    const until = share && new Date(Date.now() + 86400000).toISOString();
    result(await rules().upsert({ ...target, link_hash: share && await hash(share), link_until: until }, { defaultToNull: false }));
    return json({ share, until });
  }
  if (admin && op === 'remove') {
    result(await files.remove([path]));
    result(await rules().upsert({ ...target, removed: true, link_hash: null, link_until: null }));
    return json({ ok: true });
  }
  return bad();
}
