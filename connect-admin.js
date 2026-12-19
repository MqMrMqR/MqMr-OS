import { request, storageURL, transfer, showFiles } from './connect.js?v=09407c74da9a';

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
  const greetings = new Map();
  $('#welcome-text').oninput = event => greetings.set(choice.value,event.target.value);
  let busy = false;
  const limits = $('#account-policy');
  const drop = $('#drop-files');
  const picker = $('#guest-files');
  const shareBox = $('#sharing');
  const progress = $('#upload-progress');
  const localDate = date => {
    if (!date) return '';
    const d = new Date(date);
    return new Date(d.getTime() - d.getTimezoneOffset()*60000).toISOString().slice(0,16);
  };
  function readLimits(form) {
    const { until, max, only } = form.elements;
    return { until: until.value ? new Date(until.value).toISOString() : null, max: max.value ? Number(max.value) : null,
      shareOnly: !!only?.checked };
  }
  function fillLimits(form, date, max) {
    form.elements.until.value = localDate(date);
    form.elements.max.value = max ?? '';
  }
  limits.onsubmit = event => {
    event.preventDefault();
    run(async () => {
      await call({ op:'account-policy', id:choice.value, ...readLimits(limits) });
      await refresh();
      return 'Account limits saved.';
    });
  };
  $('#welcome-form').onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const id = choice.value;
      const message = $('#welcome-text').value.trim();
      await call({op:'welcome',id,message});
      accounts.find(a=>a.id===id).welcome=message;
      if ($('#welcome-text').value.trim()===message) greetings.delete(id);
      return 'Guest greeting saved.';
    });
  };
  function hideShare() {
    shareBox.hidden = true;
    $('#share-url').value = '';
  }
  $('#copy-share').onclick = async () => {
    const field = $('#share-url');
    field.select();
    try { await navigator.clipboard.writeText(field.value); status.textContent = 'Link copied.'; }
    catch { status.textContent = 'Copy the selected link.'; }
  };
  for (const type of ['dragenter','dragover','dragleave','drop']) drop.addEventListener(type, event => {
    event.preventDefault();
    drop.classList.toggle('dragging', type === 'dragover' || type === 'dragenter');
    if (type !== 'drop' || busy || !event.dataTransfer.files.length) return;
    picker.files = event.dataTransfer.files;
    status.textContent = picker.files.length + ' selected. Check the guest and press Upload.';
  });

  function fileTools(file, row) {
    const id = choice.value;
    const key = file.key;
    const tools = document.createElement('details');
    tools.className = 'per-file';
    const summary = document.createElement('summary');
    summary.textContent = 'Limits & sharing';
    const form = upload.cloneNode(true);
    form.removeAttribute('id');
    form.querySelectorAll('input,button').forEach(control => control.disabled = false);
    form.querySelector('#drop-files').remove();
    form.querySelector('button').textContent = 'Save limits';
    fillLimits(form, file.until, file.max);
    form.elements.only.checked = !!file.shareOnly;
    form.onsubmit = event => {
      event.preventDefault();
      run(async () => {
        await call({ op:'file-policy', id, key, ...readLimits(form) });
        await files();
        return 'File limits saved.';
      });
    };
    const issue = document.createElement('button');
    issue.type = 'button';
    issue.className = 'connect-button';
    const active = file.linkUntil && Date.parse(file.linkUntil) > Date.now();
    issue.textContent = active ? 'Replace one-time link' : 'Create one-time link';
    issue.onclick = () => run(async () => {
      const { share } = await call({ op:'share', id, key });
      await files();
      $('#share-url').value = location.origin + '/downloads.html#' + share;
      shareBox.hidden = false;
      $('#share-url').focus();
      $('#share-url').select();
      return 'Link created for ' + file.name + '. Previous links for this file are invalid.';
    });
    tools.append(summary,form,issue);
    if (active) {
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'connect-button';
      revoke.textContent = 'Revoke link';
      revoke.onclick = () => run(async () => {
        await call({ op:'revoke-share', id, key });
        await files();
        return 'Link revoked.';
      });
      tools.append(revoke);
    }
    row.append(tools);
  }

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

  const find = $('#find-file'), sort = $('#file-sort'), layout = $('#file-layout');
  let entries = [];
  function arrange() {
    const query = find.value.trim().toLowerCase();
    let visible = 0, bytes = 0;
    const ordered = [...entries].sort((a,b) => {
      if (sort.value === 'name') return a.file.name.localeCompare(b.file.name,undefined,{numeric:true});
      if (sort.value === 'created') return Date.parse(b.file.created) - Date.parse(a.file.created);
      return b.file[sort.value]-a.file[sort.value];
    });
    for (const { file, row } of ordered) {
      row.hidden = !file.name.toLowerCase().includes(query);
      if (!row.hidden) { visible++; bytes += file.size || 0; }
      list.append(row);
    }
    $('#file-count').textContent = visible + ' of ' + entries.length + ' files · ' + (bytes/1048576).toFixed(2) + ' MB';
  }
  find.oninput = sort.onchange = arrange;
  layout.onclick = () => {
    const grid = list.classList.toggle('file-grid');
    layout.textContent = grid ? 'List view' : 'Grid view';
    layout.setAttribute('aria-pressed',String(grid));
  };
  async function files() {
    entries = [];
    $('#file-count').textContent = '';
    const id = choice.value;
    list.replaceChildren();
    hideShare();
    const guest = accounts.find(a => a.id === id);
    fillLimits(limits, guest.valid_until, guest.max_downloads);
    $('#welcome-text').value = greetings.get(id) ?? guest.welcome ?? '';
    if (queueOwner!==id) clearQueue();
    const expired = guest.valid_until && Date.parse(guest.valid_until) <= Date.now();
    $('#guest-summary').textContent = (expired ? 'Expired · ' : '') + 'Last login: ' +
      (guest.last_login ? new Date(guest.last_login).toLocaleString() : 'Never') +
      ' · Downloads: ' + guest.downloads + (guest.max_downloads ? ' / ' + guest.max_downloads : '');
    $('#downloads-log').replaceChildren();
    toggle.textContent = accounts.find(a => a.id === id).enabled ? 'Disable' : 'Enable';
    const data = await call({ op: 'list', id });
    showFiles(list, data.files, file => {
      if (busy || !confirm('Permanently delete “' + file.name + '” from this account?')) return;
      run(async () => {
        await call({ op: 'remove', id, key: file.key });
        await files();
        return 'File removed.';
      });
    }, 'Remove', (file,row) => {
      fileTools(file,row);
      entries.push({file,row});
    });
    arrange();
    const log = $('#downloads-log');
    if (!data.history.length) log.textContent = 'No downloads yet.';
    for (const event of data.history) {
      const item = document.createElement('li');
      item.textContent = new Date(event.date).toLocaleString() + ' · ' + event.name + (event.share ? ' · One-time link' : '');
      log.append(item);
    }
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
    find.value = '';
    upload.reset();
    reset.reset();
    reset.hidden = true;
    run(files);
  };
  toggle.onclick = () => run(async () => {
    const enabled = !accounts.find(a => a.id === choice.value).enabled;
    await call({ op: 'toggle', id: choice.value, enabled });
    await refresh();
    return enabled ? 'Access enabled.' : 'Guest signed out. Downloads are blocked.';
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
  let queueOwner, queue = [], policy;
  const retry = $('#retry-files');
  function clearQueue() {
    queue = [];
    queueOwner = null;
    retry.hidden = true;
    $('#upload-queue').replaceChildren();
    upload.reset();
  }
  function sendBatch() {
    if (choice.value!==queueOwner) return;
    run(async () => {
      retry.hidden = true;
      try {
        for (const entry of queue) {
          if (entry.done || choice.value!==queueOwner || panel.hidden) continue;
          const {file,label} = entry;
          label.textContent = file.name+' · Uploading…';
          try {
            if (!file.size || file.size>25*1024*1024) throw Error('Choose a file between 1 byte and 25 MiB.');
            const {url} = await call({op:'upload',id:queueOwner,name:file.name,size:file.size,...policy});
            await transfer(storageURL(url,true),file,progress,file.size);
            entry.done=true;
            label.textContent=file.name+' · Uploaded';
            entry.file=null;
          } catch(error) { label.textContent=file.name+' · '+error.message; }
        }
      } finally {
        progress.hidden=true;
        retry.hidden=queue.every(item=>item.done);
        await files();
      }
      return queue.filter(item=>item.done).length+' / '+queue.length+' uploaded.';
    });
  }
  retry.onclick = sendBatch;
  upload.onsubmit = event => {
    event.preventDefault();
    if (busy || !picker.files.length) return;
    const selected = [...picker.files];
    const limits = readLimits(upload);
    clearQueue();
    queueOwner = choice.value;
    policy = limits;
    queue = selected.map(file=>{
      const label = document.createElement('li');
      label.textContent=file.name+' · Waiting';
      $('#upload-queue').append(label);
      return {file,label};
    });
    sendBatch();
  };
  panel.hidden = false;
}
