import { mailUsage } from './mail-usage.js?v=09407c74da9a';
import { enter } from './page-motion.js?v=09407c74da9a';
import { decorate } from './ui-icons.js?v=09407c74da9a';
import { request } from './connect.js?v=09407c74da9a';

const sections = { overview:'Overview', appearance:'Appearance', temp:'Temp Settings', social:'Social accounts',
  analytics:'Analytics', mailbox:'Mail usage', files:'Connect', activity:'Activity log', operations:'Service status', security:'Security' };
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
    if (!['appearance','social','temp'].includes(section) || !(event.ctrlKey || event.metaKey)) return;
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
    const editing = key==='appearance' || key==='social' || key==='temp';
    $('#temp-settings').hidden = key!=='temp';
    $('#studio-form').hidden = $('.edit-actions').hidden = !editing;
    identity.hidden = appearance.hidden = key!=='appearance';
    links.hidden = key!=='social';
    $('#operations').hidden=key!=='operations';
    if (key==='operations') diagnostics();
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
    if (changed && key!=='operations') {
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
  let checks=0;
  async function diagnostics() {
    const ticket=++checks;
    const report=$('#service-report'), log=$('#failure-log');
    const item = (tag,value) => {
      const node=document.createElement(tag);
      node.textContent=value;
      return node;
    };
    report.textContent='Checking…';
    log.replaceChildren();
    if (demo) { report.textContent='Local preview · Live checks are disabled.'; return; }
    try {
      const data=await request({op:'health'},owner);
      if (ticket!==checks || nav.hidden) return;
      report.replaceChildren();
      const activity = value=>value?stamp.format(new Date(value)):'No recorded activity';
      for (const [name,result] of [
        ['Network',navigator.onLine?'Online':'Offline'],['Session gateway','Responding'],
        ['Supabase · Auth & database','Verified'],['Connect · Private storage',data.storage?'Available':'Check storage'],
        ['Cloudflare · Latest inbound',activity(data.inbound)],['Resend · Latest outbound',activity(data.outbound)]
      ]) report.append(item('dt',name),item('dd',result));
      if (!data.errors.length) log.textContent='No server errors recorded.';
      for (const entry of data.errors) log.append(item('li',stamp.format(new Date(entry.stamp))+' · '+entry.area+' · HTTP '+entry.code+' × '+entry.events));
    } catch {
      if (ticket===checks) report.textContent='Check failed. Verify your connection and session.';
    }
  }
  $('#check-services').onclick=diagnostics;
  const dialog=$('#studio-tools'), results=$('#tools-list'), query=$('#settings-query');
  dialog.querySelector('button').onclick=()=>dialog.close();
  dialog.onclose=()=>{ if (!dialog.open) results.replaceChildren(); };
  function compare() {
    if (!initial) return;
    $('#tools-title').textContent='Compare changes';
    query.hidden=true;
    results.replaceChildren();
    const walk = (before,after,path) => {
      if (before===after) return;
      if (after && typeof after==='object' && !Array.isArray(after)) {
        for (const key of Object.keys(after)) walk(before?.[key],after[key],path?path+' / '+key:key);
        return;
      }
      if (JSON.stringify(before)===JSON.stringify(after)) return;
      const line=document.createElement('section');
      const heading=document.createElement('strong');
      heading.textContent=path;
      line.append(heading);
      for (const [caption,value] of [['Saved',before],['Draft',after]]) {
        const row=document.createElement('div');
        row.textContent=caption+' · ';
        if (path.endsWith('/ photo') && value?.startsWith('data:image/webp;base64,')) {
          const img=document.createElement('img'); img.src=value; img.alt=caption+' avatar'; img.width=36;
          row.append(img);
        } else {
          if (/^#[0-9a-f]{6}$/i.test(value)) {
            const swatch=document.createElement('i'); swatch.style.backgroundColor=value; row.append(swatch);
          }
          row.append(Array.isArray(value)?value.join(' → '):String(value??'')||'Default');
        }
        line.append(row);
      }
      results.append(line);
    };
    walk(JSON.parse(initial),read(),'');
    if (!results.childElementCount) results.textContent='No unpublished changes.';
    dialog.showModal();
  }
  $('#compare').onclick=compare;
  function commands() {
    if (nav.hidden || dialog.open) return;
    $('#tools-title').textContent='Commands';
    query.hidden=false;
    query.value='';
    const items=Object.entries(sections).map(([id,name])=>[name,()=>go(id)]);
    items.push(['Compare changes',compare],['Undo',()=>undo.click()],['Redo',()=>redo.click()],
      ['Lock Admin',()=>$('#lock-editor').click()],['Refresh activity',()=>{go('activity');}]);
    for (const [container,dest] of [[identity,'appearance'],[appearance,'appearance'],[links,'social'],[$('#temp-settings'),'temp'],[$('#mail-usage'),'mailbox'],[$('#connect-panel'),'files'],[$('#traffic'),'analytics']]) {
      for (const field of container.querySelectorAll('input:not([type=hidden]),textarea,select')) {
        const name=field.labels?.[0];
        const raw=name ? [...name.childNodes].filter(n=>n.nodeType===3 || n.nodeName==='SPAN').map(n=>n.textContent.trim()).join(' ').trim() : '';
        const label=raw || field.getAttribute('aria-label') || field.id.replaceAll('-',' ');
        if (!label) continue;
        items.push([sections[dest]+' · '+label.slice(0,68),()=>{
          go(dest);
          for (let el=field.parentElement;el;el=el.parentElement) if(el.tagName==='DETAILS') el.open=true;
          field.scrollIntoView({block:'center'});
          field.focus({preventScroll:true});
        }]);
      }
    }
    query.oninput=()=>{
      results.replaceChildren();
      const match=query.value.trim().toLowerCase().split(/\s+/);
      for (const [title,run] of items) {
        if (!match.every(term=>title.toLowerCase().includes(term))) continue;
        const button=document.createElement('button');
        button.type='button';
        button.textContent=title;
        button.onclick=()=>{dialog.close();run();};
        results.append(button);
      }
      if (!results.childElementCount) results.textContent='No matches.';
      results.scrollTop=0;
    };
    query.oninput();
    dialog.showModal();
    query.focus();
  }
  dialog.addEventListener('keydown',event=>{
    if (query.hidden) return;
    const buttons=[...results.children];
    if(event.key==='Enter' && event.target===query) {event.preventDefault();buttons[0]?.click();}
    if (['ArrowDown','ArrowUp'].includes(event.key) && buttons.length) {
      event.preventDefault();
      const i=buttons.indexOf(event.target);
      buttons[event.key==='ArrowDown'?(i+1)%buttons.length:i<=0?buttons.length-1:i-1].focus();
    }
  });
  document.addEventListener('keydown',event=>{
    if (!nav.hidden && (event.ctrlKey||event.metaKey) && event.key.toLowerCase()==='k') {
      event.preventDefault();
      commands();
    }
  });
  const hotkey = /Mac|iPad|iPhone/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  $('#run-command').textContent = hotkey;
  $('#run-command').title = 'Commands · ' + hotkey;
  $('#run-command').onclick=commands;
  $('#mobile-lock').onclick = () => $('#lock-editor').click();
  for (const id of ['#mobile-lock','#lock-editor']) decorate($(id),'lock','Lock',id==='#mobile-lock');
  return {
    capture,
    saved() { initial = baseline = snapshot(); sync(); },
    start(client,preview) {
      owner = client;
      quota.start(client,preview);
      $('#run-command').hidden=false;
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
      checks++;
      $('#operations').hidden=$('#run-command').hidden=true;
      $('#service-report').replaceChildren();
      $('#failure-log').replaceChildren();
      dialog.close();
      results.replaceChildren();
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
