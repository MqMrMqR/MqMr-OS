import { mailUsage } from './mail-usage.js?v=82963c910948';
import { enter } from './page-motion.js?v=82963c910948';
import { decorate } from './ui-icons.js?v=82963c910948';
import { request } from './connect.js?v=82963c910948';

const sections = { overview:'Overview', appearance:'Appearance', social:'Social accounts',
  analytics:'Analytics', mailbox:'Mail usage', files:'Connect', activity:'Activity log', security:'Security' };
const $ = selector => document.querySelector(selector);
const nav = $('#studio-nav');
const historyLimit = 60;
const mobileSections = new Set(['overview','appearance','mailbox','files']);

export function createStudio({ read, apply, canEdit, mark }) {
  let past = [], next = [], initial = '', baseline = '', section, owner, demo, seq = 0;
  const quota = mailUsage();
  const primary = nav.querySelector('nav');
  const overflow = $('#studio-overflow');
  const more = $('#studio-more');
  decorate(more,'more','More');

  function toggleMore(open) {
    overflow.toggleAttribute('data-open', open);
    more.setAttribute('aria-expanded', String(open));
  }
  more.onclick = () => toggleMore(!overflow.hasAttribute('data-open'));
  document.addEventListener('click', event => {
    if (!primary.contains(event.target)) toggleMore(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && overflow.hasAttribute('data-open')) {
      toggleMore(false);
      more.focus();
    }
  });
  const form = $('#profile-editor');
  const [identity, appearance, links] = form.querySelectorAll('fieldset');
  const undo = $('#undo'), redo = $('#redo');
  const snapshot = () => JSON.stringify(read());
  function sync() {
    undo.disabled = !past.length;
    redo.disabled = !next.length;
  }
  function capture() {
    if (!baseline) return false;
    const current = snapshot();
    if (current !== baseline) {
      past.push(baseline);
      if (past.length > historyLimit) past.shift();
      next = [];
      baseline = current;
    }
    sync();
    return baseline !== initial;
  }
  function step(from,to) {
    if (!canEdit() || !from.length) return;
    to.push(baseline);
    baseline = from.pop();
    apply(JSON.parse(baseline));
    mark(baseline !== initial);
    sync();
    $('#editor-status').textContent = baseline === initial ? 'No unpublished changes.' : 'Unsaved changes.';
  }
  undo.onclick = () => step(past,next);
  redo.onclick = () => step(next,past);
  decorate(undo,'undo','Undo',true);
  decorate(redo,'redo','Redo',true);
  document.addEventListener('keydown', event => {
    if (!['appearance','social'].includes(section) || !(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (!$('#save-profile').disabled) form.requestSubmit();
    }
    if (event.target.closest('input,textarea,select')) return;
    if (['z','y'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      (event.shiftKey || event.key.toLowerCase()==='y' ? redo : undo).click();
    }
  });
  const stamp = new Intl.DateTimeFormat(undefined,{ month:'short', day:'numeric', hour:'numeric', minute:'2-digit' });
  async function summary() {
    const ticket = ++seq;
    const note = $('#event-feedback');
    if (demo) { note.textContent = 'Local preview · Activity and traffic require an owner session.'; return; }
    try {
      const data = await request({op:'overview'},owner);
      if (ticket !== seq || nav.hidden) return;
      $('#views-total').textContent = data.views.toLocaleString();
      $('#transfers-total').textContent = data.downloads.toLocaleString();
      $('#active-total').textContent = data.active + ' / ' + data.accounts;
      note.textContent = data.events.length ? (section === 'activity' ? 'Last 100 changes' : '') : 'No changes recorded yet.';
      $('#events').replaceChildren(...data.events.slice(0,section==='activity'?100:6).map(item=>{
        const li = document.createElement('li');
        const area = document.createElement('span'), label = document.createElement('span'), time = document.createElement('time');
        area.textContent = item.area;
        label.textContent = item.event;
        time.textContent = stamp.format(new Date(item.happened_at));
        time.title = new Date(item.happened_at).toLocaleString();
        li.append(area,label,time);
        return li;
      }));
    } catch { if (ticket===seq) note.textContent='Could not load activity. Try Refresh.'; }
  }
  $('#events-refresh').onclick = summary;
  function go(key) {
    if (!Object.hasOwn(sections,key)) key = 'overview';
    if (overflow.contains(document.activeElement) && more.getClientRects().length) more.focus();
    toggleMore(false);
    more.classList.toggle('section-current', !mobileSections.has(key));
    const changed = section && section !== key;
    section = key;
    document.body.dataset.section = key;
    $('.studio-top h1').textContent = sections[key];
    for (const item of nav.querySelectorAll('[data-go]')) item.setAttribute('aria-current', item.dataset.go===key?'page':'false');
    const editing = key==='appearance' || key==='social';
    $('#studio-form').hidden = $('.edit-actions').hidden = !editing;
    identity.hidden = appearance.hidden = key!=='appearance';
    links.hidden = key!=='social';
    quota.show(key === 'mailbox', owner, demo);
    $('#overview').hidden = key!=='overview';
    $('#activity').hidden = key!=='activity' && key!=='overview';
    $('#full-log').hidden = key==='activity';
    $('#activity h2').textContent = key==='activity' ? 'Changes' : 'Recent activity';
    $('#editor-status').hidden = !editing;
    $('#demo-notice').hidden = !(demo && ['analytics','files','security'].includes(key));
    if (!$('#activity').hidden) summary();
    if (key==='analytics' && !demo) $('#traffic-refresh').click();
    if (key==='files' && !demo && !$('#guest-choice').options.length) $('#refresh-guests').click();
    if (changed) {
      const target = editing ? form : $({overview:'#overview',activity:'#activity',analytics:'#traffic',mailbox:'#mail-usage',files:'#connect-panel',security:'#devices-panel'}[key]);
      enter(target,undefined,true);
    }
    $('.workspace-scroll').scrollTop = 0;
    $('.appearance-preview').scrollTop = 0;
  }
  for (const [key,name] of Object.entries(sections)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.go = key;
    decorate(button,key === 'mailbox' ? 'ALL' : key,name);
    if (mobileSections.has(key)) primary.insertBefore(button, more);
    else overflow.append(button);
  }
  document.querySelectorAll('[data-go]').forEach(button => button.onclick = () => go(button.dataset.go));
  form.addEventListener('invalid',event=>{
    const destination = links.contains(event.target) ? 'social' : 'appearance';
    if (destination !== section && event.target === form.querySelector(':invalid')) go(destination);
  },true);
  $('#mobile-lock').onclick = () => $('#lock-editor').click();
  for (const id of ['#mobile-lock','#lock-editor']) decorate($(id),'lock','Lock',id==='#mobile-lock');
  return {
    capture,
    saved() { initial = baseline = snapshot(); sync(); },
    start(client,preview) {
      owner = client;
      demo = preview;
      past = []; next = [];
      initial = baseline = snapshot();
      sync();
      nav.hidden = $('#mobile-lock').hidden = false;
      go(section || 'overview');
    },
    hide() {
      seq++;
      toggleMore(false);
      quota.clear();
      section = null;
      delete document.body.dataset.section;
      $('#demo-notice').hidden = true;
      nav.hidden = $('#overview').hidden = $('#activity').hidden = $('#studio-form').hidden = true;
      $('#mobile-lock').hidden = $('.edit-actions').hidden = true;
      $('#editor-status').hidden = false;
      $('#events').replaceChildren();
      past = []; next = []; baseline = initial = '';
    }
  };
}
