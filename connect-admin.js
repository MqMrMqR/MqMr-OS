import { request, storageURL, showFiles } from './connect.js';

export function manageConnect(owner) {
  const $ = selector => document.querySelector(selector);
  const panel = $('#connect-panel');
  const status = $('#guest-status');
  const choice = $('#guest-choice');
  const tools = $('#guest-tools');
  const list = $('#guest-list');
  const toggle = $('#toggle-guest');
  const reset = $('#guest-reset');
  const upload = $('#guest-upload');
  const call = body => request(body, owner);
  let accounts = [];
  let busy = false;

  async function run(action) {
    if (busy || panel.hidden) return;
    busy = true;
    const controls = panel.querySelectorAll('input,select,button');
    controls.forEach(control => control.disabled = true);
    status.textContent = 'Working…';
    try {
      status.textContent = await action() || '';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      controls.forEach(control => control.disabled = false);
      busy = false;
    }
  }

  async function files() {
    const id = choice.value;
    list.replaceChildren();
    toggle.textContent = accounts.find(a => a.id === id).enabled ? 'Disable' : 'Enable';
    const data = await call({ op: 'list', id });
    showFiles(list, data.files, file => {
      if (busy || !confirm('Permanently delete “' + file.name + '” from this account?')) return;
      run(async () => {
        await call({ op: 'remove', id, key: file.key });
        await files();
        return 'File removed.';
      });
    }, 'Remove');
  }

  async function refresh(selected = choice.value) {
    tools.hidden = true;
    reset.hidden = true;
    reset.reset();
    upload.reset();
    accounts = (await call({ op: 'accounts' })).accounts;
    choice.replaceChildren(...accounts.map(a => new Option(a.email + (a.enabled ? '' : ' · Disabled'), a.id)));
    if (!accounts.length) return 'No guests yet. Add an account to assign files.';
    if (accounts.some(a => a.id === selected)) choice.value = selected;
    tools.hidden = false;
    await files();
  }

  $('#refresh-guests').onclick = () => run(() => refresh());
  $('#new-guest').onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const { id } = await call({ op: 'create', email: $('#guest-email').value, password: $('#guest-password').value });
      $('#new-guest').reset();
      await refresh(id);
      return 'Guest added. Share their credentials privately.';
    });
  };
  choice.onchange = () => {
    upload.reset();
    reset.reset();
    reset.hidden = true;
    run(files);
  };
  toggle.onclick = () => run(async () => {
    const enabled = !accounts.find(a => a.id === choice.value).enabled;
    await call({ op: 'toggle', id: choice.value, enabled });
    await refresh();
    return enabled ? 'Access enabled.' : 'Guest signed out. Existing download links expire within one minute.';
  });
  $('#change-password').onclick = () => {
    reset.reset();
    reset.hidden = !reset.hidden;
    if (!reset.hidden) $('#reset-password').focus();
  };
  reset.onsubmit = event => {
    event.preventDefault();
    run(async () => {
      await call({ op: 'reset', id: choice.value, password: $('#reset-password').value });
      reset.reset();
      reset.hidden = true;
      return 'Password changed. Guest signed out.';
    });
  };
  upload.onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const selected = Array.from($('#guest-files').files);
      const id = choice.value;
      let count = 0;
      try {
        for (const file of selected) {
          status.textContent = 'Uploading ' + (count + 1) + ' / ' + selected.length + ' · ' + file.name;
          const { url } = await call({ op: 'upload', id, name: file.name, size: file.size });
          const response = await fetch(storageURL(url, true), {
            method: 'PUT', body: file, headers: { 'Content-Type': 'application/octet-stream', 'cache-control': 'max-age=0' },
            credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(180000)
          });
          if (!response.ok) throw Error('Upload failed. Check the file size and try again.');
          count++;
        }
      } catch (error) {
        throw Error(count + ' uploaded. ' + error.message);
      } finally {
        upload.reset();
        await files();
      }
      return count + ' uploaded.';
    });
  };
  panel.hidden = false;
  run(() => refresh());
}
