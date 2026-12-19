import { request } from './connect.js?v=09407c74da9a';

const MiB = 1024 * 1024;
const format = new Intl.NumberFormat('en-US', {maximumFractionDigits: 2});
const $ = id => document.getElementById(id);

function bytes(n) {
  if (n < 1024) return n + ' B';
  if (n < MiB) return format.format(n / 1024) + ' KiB';
  return format.format(n / MiB) + ' MiB';
}

function meter(key, used, total, display) {
  const free = Math.max(0, total - used);
  const percent = used * 100 / total;
  const bar = $(key + '-bar');
  bar.max = total;
  bar.value = used;
  bar.classList.toggle('near-limit', percent >= 85);
  $(key + '-value').textContent = display(used) + ' / ' + display(total);
  $(key + '-free').textContent = display(free) + ' remaining';
  const ratio = percent > 0 && percent < 0.01 ? '<0.01' :
    percent < 100 && percent > 99.99 ? '>99.99' : format.format(percent);
  $(key + '-percent').textContent = ratio + '% used';
}

export function mailUsage() {
  const panel = $('mail-usage');
  const form = $('quota-form');
  const storage = $('quota-storage');
  const messages = $('quota-messages');
  const note = $('quota-status');
  const refresh = $('quota-refresh');
  const save = $('quota-save');
  const reset = $('quota-reset');
  let owner, preview, current, sample, busy = false, generation = 0;
  const changed = () => current && (storage.valueAsNumber !== current.storageMiB ||
    messages.valueAsNumber !== current.messageLimit);

  function sync() {
    refresh.disabled = busy;
    storage.disabled = messages.disabled = busy;
    reset.disabled = busy || !changed();
    save.disabled = reset.disabled || !form.checkValidity();
  }

  function warn(data) {
    const meter = $('quota-warning');
    const high = [['Messages',data.messages/data.messageLimit],['Storage',data.storedBytes/(data.storageMiB*MiB)]]
      .filter(([,ratio])=>ratio>=.85);
    meter.hidden=!high.length;
    meter.textContent=high.length ? high.map(([label,n])=>label+' '+Math.floor(n*100)+'% used').join(' · ')+' — Review limits ↗' : '';
  }
  async function check() {
    const ticket=generation;
    if ((!owner && !preview) || busy || document.hidden) return;
    try {
      const data=preview ? sample : await request({op:'inbox-quota'},owner);
      if (ticket===generation && !busy) warn(data);
    } catch { /* Leave the last known warning until a successful refresh. */ }
  }
  function render(data) {
    warn(data);
    current = data;
    meter('storage', data.storedBytes, data.storageMiB * MiB, bytes);
    meter('messages', data.messages, data.messageLimit, format.format);
    storage.min = Math.max(1, Math.ceil(data.storedBytes / MiB));
    messages.min = Math.max(1, data.messages);
    storage.value = data.storageMiB;
    messages.value = data.messageLimit;
    $('quota-data').hidden = false;
  }

  async function update(write = false, quiet = false) {
    if (busy || panel.hidden) return;
    const ticket = generation;
    busy = true;
    if (!quiet) note.textContent = write ? 'Saving limits…' : 'Refreshing usage…';
    const body = write ? {op:'set-inbox-quota', storageMiB:storage.valueAsNumber,
      messageLimit:messages.valueAsNumber, revision:current.revision} : {op:'inbox-quota'};
    sync();
    try {
      if (preview && write) sample = {...sample, storageMiB:body.storageMiB, messageLimit:body.messageLimit};
      const data = preview ? sample : await request(body,owner);
      if (generation !== ticket) return;
      render(data);
      note.textContent = preview ? 'Local preview · Sample usage and limits' :
        write ? 'Limits saved.' : 'Updated ' + new Date().toLocaleTimeString();
      if (messages.valueAsNumber === data.messages || storage.valueAsNumber * MiB === data.storedBytes) {
        note.textContent += ' Mailbox full. Increase the limits to receive mail.';
      }
    } catch (error) {
      if (generation === ticket) note.textContent = error.status === 409 ? error.message :
        'Could not confirm mailbox limits. Refresh to check the latest values.';
    } finally {
      if (ticket === generation) {
        busy = false;
        sync();
      }
    }
  }

  form.oninput = () => {
    sync();
    note.textContent = form.checkValidity() ? (changed() ? 'Unsaved changes.' : '') :
      'Enter whole numbers of at least ' + storage.min + ' MiB and ' + messages.min + ' messages.';
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (!save.disabled) update(true);
  };
  reset.onclick = () => { render(current); note.textContent = ''; sync(); };
  refresh.onclick = () => {
    if (!changed() || confirm('Discard unsaved limit changes and refresh?')) update();
  };
  setInterval(() => {
    if (panel.hidden) check();
    if (!panel.hidden && !document.hidden && !changed() && !form.contains(document.activeElement)) update(false,true);
  },60000);

  return {
    start(client,demo) {
      owner=client;
      preview=demo;
      if (demo) sample ??= {messages:30, storedBytes:482745, messageLimit:10000, storageMiB:128, revision:1};
      check();
    },
    show(visible, client, demo) {
      panel.hidden = !visible;
      if (!visible) return;
      owner = client;
      preview = demo;
      if (demo) sample ??= {messages:30, storedBytes:482745, messageLimit:10000, storageMiB:128, revision:1};
      if (!changed()) update();
    },
    clear() {
      generation++;
      $('quota-warning').hidden=true;
      panel.hidden = $('quota-data').hidden = true;
      busy = false;
      current = owner = sample = null;
      form.reset();
      note.textContent = '';
      for (const node of panel.querySelectorAll('.quota-meter span[id], .quota-meter strong')) node.textContent = '';
      for (const bar of panel.querySelectorAll('progress')) { bar.removeAttribute('value'); bar.removeAttribute('max'); }
      storage.min = messages.min = 1;
      sync();
    }
  };
}
