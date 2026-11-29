const stores = ['drafts', 'files'];

export function openDrafts(factory = globalThis.indexedDB, { key, preview = false } = {}) {
  return new Promise((resolve, reject) => {
    const request = factory.open(preview ? 'mqr-inbox-preview-drafts' : 'mqr-inbox-drafts', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      const drafts = db.createObjectStore('drafts', { keyPath: ['account', 'id'] });
      drafts.createIndex('account', 'account');
      db.createObjectStore('files', { keyPath: ['account', 'id'] });
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error('Close older Inbox tabs and try again.'));
    request.onsuccess = () => resolve(draftStore(request.result, key));
  });
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function draftStore(db, getKey) {
  let keyRequest;
  const key = () => {
    keyRequest ??= Promise.resolve().then(getKey).then(value => {
      const bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0));
      return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
    }).catch(error => { keyRequest = undefined; throw error; });
    return keyRequest;
  };
  const aad = (draft, part) => encoder.encode(JSON.stringify([draft.account, draft.id, part]));
  async function encrypt(draft, part, data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    return { iv, bytes: await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(draft, part) }, await key(), data) };
  }
  async function decrypt(draft, part, { iv, bytes }) {
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad(draft, part) }, await key(), bytes);
  }
  function read(store, lookup) {
    return new Promise((resolve, reject) => {
      const request = lookup(db.transaction(store).objectStore(store));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function change(draft, remove, files) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, 'readwrite');
      const drafts = tx.objectStore('drafts');
      const key = [draft.account, draft.id];
      const request = drafts.get(key);
      let result;
      tx.onabort = () => reject(tx.error || Error('Draft storage is unavailable.'));
      tx.oncomplete = () => resolve(result);
      request.onsuccess = () => {
        const existing = request.result;
        if (remove && !existing) { result = true; return; }
        if ((existing?.revision || 0) !== draft.revision) return;
        const attachments = tx.objectStore('files');
        if (remove) {
          drafts.delete(key);
          attachments.delete(key);
          result = true;
        } else {
          result = true;
          drafts.put({ ...draft, revision: draft.revision + 1 });
          if (files) attachments.put({ account: draft.account, id: draft.id, files });
        }
      };
    });
  }

  async function save(draft, files) {
    const { account, id, revision, ...content } = draft;
    const record = { account, id, revision };
    if (getKey) {
      record.sealed = await encrypt(record, 'draft', encoder.encode(JSON.stringify(content)));
      if (files) {
        const sealed = [];
        for (const [index, file] of files.entries()) {
          const meta = encoder.encode(JSON.stringify({ name: file.name, type: file.type }));
          const prefix = new Uint8Array(4);
          new DataView(prefix.buffer).setUint32(0, meta.length);
          const data = await new Blob([prefix, meta, file.blob]).arrayBuffer();
          sealed.push(await encrypt(record, index, data));
        }
        files = { sealed };
      }
    } else Object.assign(record, content);
    return await change(record, false, files) ? { ...draft, revision: revision + 1 } : undefined;
  }

  async function filesFor(draft) {
    const entry = await new Promise((resolve, reject) => {
      const tx = db.transaction(stores);
      const id = [draft.account, draft.id];
      const current = tx.objectStore('drafts').get(id);
      const files = tx.objectStore('files').get(id);
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => {
        if (current.result?.revision !== draft.revision) reject(Error('The draft changed in another tab. Refresh the list.'));
        else resolve(files.result?.files);
      };
    });
    if (!entry?.sealed) return entry || [];
    return Promise.all(entry.sealed.map(async (item, index) => {
      const data = await decrypt(draft, index, item);
      const length = new DataView(data).getUint32(0);
      const meta = JSON.parse(decoder.decode(data.slice(4, 4 + length)));
      return { ...meta, blob: new Blob([data.slice(4 + length)], { type: meta.type }) };
    }));
  }

  return {
    async migrate() {
      if (!getKey) return;
      const records = await read('drafts', store => store.getAll());
      for (const record of records) {
        if (record.sealed) continue;
        try { await save(record, await filesFor(record)); }
        catch (error) {
          const latest = await read('drafts', store => store.get([record.account, record.id]));
          if (latest && latest.revision === record.revision) throw error;
        }
      }
    },
    async list(account) {
      const records = await read('drafts', store => store.index('account').getAll(account));
      const result = [];
      for (const record of records) {
        if (record.sealed) {
          const data = await decrypt(record, 'draft', record.sealed);
          const { sealed, ...identity } = record;
          result.push({ ...identity, ...JSON.parse(decoder.decode(data)) });
        } else if (getKey) {
          const migrated = await save(record, await filesFor(record));
          if (migrated) result.push(migrated);
        } else result.push(record);
      }
      return result;
    },
    files: filesFor,
    async assertCurrent(draft) {
      const current = await read('drafts', store => store.get([draft.account, draft.id]));
      if (current?.revision !== draft.revision) throw Error('The draft changed in another tab. Refresh the list.');
    },
    save,
    close() { keyRequest = undefined; db.close(); },
    remove: draft => change(draft, true)
  };
}
