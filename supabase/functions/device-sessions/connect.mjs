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
  let id;

  if (admin) {
    if (op === 'accounts') {
      await ensureBucket(db.storage);
      return json({ accounts: result(await accounts().select('id,email,enabled').order('email')) });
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
    const digest = await hash(body.token);
    if (op === 'logout') {
      result(await accounts().update({ session_hash: null, expires_at: null }).eq('session_hash', digest));
      return json({ ok: true });
    }
    // Never use a folder or account id supplied by a guest.
    const account = result(await accounts().select('id').eq('session_hash', digest).eq('enabled', true)
      .gt('expires_at', new Date().toISOString()).maybeSingle());
    if (!account) return denied();
    id = account.id;
    if (op !== 'list' && op !== 'download') return bad();
  }

  const files = db.storage.from(bucket);
  if (op === 'list') {
    const items = [];
    for (let offset = 0; ; offset += 100) {
      const page = result(await files.list(id, { limit: 100, offset, sortBy: { column: 'created_at', order: 'desc' } }));
      for (const item of page) {
        const name = fileName(item.name);
        if (name) items.push({ key: item.name, name, size: item.metadata?.size, created: item.created_at });
      }
      if (page.length < 100) break;
    }
    return json({ files: items });
  }
  if (admin && op === 'upload') {
    if (!validName(body.name) || !Number.isSafeInteger(body.size) || body.size < 1 || body.size > limit) {
      return json({ error: 'Choose a nonempty file up to 25 MB with a shorter name.' }, 400);
    }
    const encoded = btoa(String.fromCharCode(...encoder.encode(body.name))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const path = id + '/' + crypto.randomUUID() + '_' + encoded;
    return json({ url: result(await files.createSignedUploadUrl(path)).signedUrl });
  }
  const name = fileName(key);
  if (!name) return bad();
  const path = id + '/' + key;
  if (op === 'download') {
    const signed = await files.createSignedUrl(path, 60);
    if (signed.error) return json({ error: 'File unavailable.' }, 404);
    const url = new URL(signed.data.signedUrl);
    url.searchParams.set('download', name);
    return json({ url: url.href });
  }
  if (admin && op === 'remove') {
    result(await files.remove([path]));
    return json({ ok: true });
  }
  return bad();
}
