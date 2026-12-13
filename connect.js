const sessionKey = 'connect-download-session';

export async function request(body, owner) {
  const headers = { 'Content-Type': 'application/json' };
  if (owner && !owner.remembered) {
    const { data } = await owner.auth.getSession();
    if (!data?.session?.access_token) throw Error('Please sign in again.');
    headers.Authorization = 'Bearer ' + data.session.access_token;
  }
  const response = await fetch('/api/device-session/' + (owner ? 'connect-admin' : 'connect'), {
    method: 'POST', headers, credentials: owner ? 'same-origin' : 'omit',
    body: JSON.stringify(body), redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(25000)
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const error = Error(result?.error || 'Connect is temporarily unavailable. Try again.');
    error.status = response.status;
    throw error;
  }
  return result;
}

export async function signInGuest(email, password) {
  const { token } = await request({ op: 'login', email, password });
  if (!token) throw Error('Could not start a session.');
  sessionStorage.setItem(sessionKey, token);
}

export function getSession() {
  return sessionStorage.getItem(sessionKey);
}

export function clearSession() {
  sessionStorage.removeItem(sessionKey);
}

export function storageURL(value, upload = false) {
  const url = new URL(value);
  const path = upload ? '/storage/v1/object/upload/sign/' : '/storage/v1/object/sign/';
  if (url.origin !== 'https://ebufvcuxcypoxwbvcbjg.supabase.co' ||
      !url.pathname.startsWith(path + 'connect-files/')) throw Error('Unexpected storage link.');
  return url.href;
}

export function transfer(url, body, progress, size) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const upload = body instanceof File;
    xhr.open(upload ? 'PUT' : 'POST', url);
    xhr.setRequestHeader('Content-Type', upload ? 'application/octet-stream' : 'application/json');
    if (upload) xhr.setRequestHeader('cache-control', 'max-age=0');
    xhr.responseType = 'blob';
    xhr.timeout = 240000;
    const meter = upload ? xhr.upload : xhr;
    progress.hidden = false;
    progress.value = 0;
    meter.onprogress = event => {
      const total = event.lengthComputable ? event.total : size;
      if (total) progress.value = Math.min(99, 100 * event.loaded / total);
      else progress.removeAttribute('value');
    };
    xhr.onload = async () => {
      if (xhr.status === 200 || xhr.status === 201) {
        progress.value = 100;
        return resolve(xhr.response);
      }
      let message;
      if (!upload) try { message = JSON.parse(await xhr.response.text()).error; } catch {}
      reject(Object.assign(Error(message || 'Transfer failed. Try again.'), { status: xhr.status }));
    };
    xhr.onerror = xhr.ontimeout = () => reject(Error('Transfer interrupted. Check your connection.'));
    xhr.send(upload ? body : JSON.stringify(body));
  });
}

function fileIcon(name) {
  const icon = document.createElement('span');
  const ext = name.split('.').pop().toLowerCase();
  icon.className = 'type-icon';
  icon.setAttribute('aria-hidden','true');
  const kinds = { archive:'zip rar tar gz 7z', image:'png gif jpg webp jpeg svg', audio:'mp3 aac ogg wav flac',
    video:'mkv mp4 webm mov', document:'pdf doc docx ppt pptx', code:'js ts json xml html css py', sheet:'xls xlsx csv' };
  icon.dataset.kind = Object.keys(kinds).find(kind => kinds[kind].split(' ').includes(ext)) || 'file';
  icon.textContent = name.includes('.') && /^[a-z0-9]{1,4}$/.test(ext) ? ext.toUpperCase() : 'FILE';
  return icon;
}

export function showFiles(list, files, action, label, customize) {
  list.replaceChildren();
  if (!files.length) {
    const message = document.createElement('li');
    message.className = 'file-note';
    message.textContent = 'No files yet.';
    list.append(message);
  }
  for (const file of files) {
    const row = document.createElement('li');
    const info = document.createElement('div');
    const title = document.createElement('bdi');
    title.textContent = file.name;
    const meta = document.createElement('small');
    const size = file.size < 1048576 ? Math.ceil(file.size / 1024) + ' KB' : (file.size / 1048576).toFixed(1) + ' MB';
    meta.textContent = size + '  ·  ' + new Date(file.created).toLocaleDateString(undefined, { dateStyle: 'medium' });
    if (file.max || customize) meta.textContent += ' · ' + file.count + (file.max ? '/' + file.max : '') + (file.count === 1 && !file.max ? ' start' : ' starts');
    if (file.until) meta.textContent += ' · Expires ' + new Date(file.until).toLocaleString();
    if (file.shareOnly) meta.textContent += ' · Link only';
    if (file.reason) meta.textContent += ' · ' + file.reason;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('aria-label', label + ' ' + file.name);
    button.className = 'connect-button';
    button.addEventListener('click', () => action(file, button));
    info.append(title, meta);
    if (!customize && file.reason) button.disabled = true;
    row.append(fileIcon(file.name), info, button);
    customize?.(file, row);
    list.append(row);
  }
}
