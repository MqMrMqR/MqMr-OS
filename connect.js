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

export function showFiles(list, files, action, label) {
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
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('aria-label', label + ' ' + file.name);
    button.className = 'connect-button';
    button.addEventListener('click', () => action(file, button));
    info.append(title, meta);
    row.append(info, button);
    list.append(row);
  }
}
