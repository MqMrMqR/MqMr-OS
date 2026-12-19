import { decorate } from './ui-icons.js?v=09407c74da9a';

const $ = selector => document.querySelector(selector);
function setting(name, value) {
  try {
    if (value === undefined) return localStorage.getItem('mqr.mail.' + name);
    localStorage.setItem('mqr.mail.' + name, value);
  } catch { /* Layout preferences are optional. */ }
}

export function workspace() {
  const root = $('#mailbox'), split = $('.mail-split'), bar = $('#mail-divider');
  const collapse = $('#collapse'), theme = $('#mail-theme'), palette = $('#palette');
  const readerFont = $('#reader-font');
  readerFont.value = setting('readerFont') === 'mono' ? 'mono' : 'reading';
  function applyReaderFont() {
    root.dataset.readerFont = readerFont.value;
  }
  applyReaderFont();
  readerFont.onchange = () => {
    applyReaderFont();
    setting('readerFont', readerFont.value);
  };
  const compose = $('#compose-dialog'), drawer = $('#mobile-mailboxes');
  for (const [id,key] of Object.entries({compose:'compose',connect:'add',aliases:'files',disconnect:'remove',commands:'command','sign-out':'lock'}))
    decorate($('#'+id),key);
  decorate($('#refresh'),'refresh','Refresh mail',true);
  decorate($('#open-search'),'filter','Search filters',true);
  function narrow(flag) {
    root.classList.toggle('narrow',flag);
    collapse.setAttribute('aria-expanded', String(!flag));
    decorate(collapse,'panel',flag?'Expand sidebar':'Collapse sidebar',true);
  }
  const tablet = matchMedia('(min-width:761px) and (max-width:1050px)');
  const sidebarPreference = () => tablet.matches ? 'tabletNarrow' : 'narrow';
  function syncSidebar() {
    const preference = setting(sidebarPreference());
    narrow(preference == null ? tablet.matches : preference === 'true');
  }
  syncSidebar();
  tablet.addEventListener('change',syncSidebar);
  collapse.onclick = () => {
    narrow(!root.classList.contains('narrow'));
    setting(sidebarPreference(),root.classList.contains('narrow'));
  };
  function resize(percent) {
    const size = Math.max(25,Math.min(57,Math.round(percent)));
    split.style.setProperty('--list-width',size+'%');
    bar.setAttribute('aria-valuenow',size);
  }
  resize(Number(setting('width')) || 36);
  const saveSize = () => setting('width',bar.getAttribute('aria-valuenow'));
  bar.onpointerdown = e => { if (e.button===0) bar.setPointerCapture(e.pointerId); };
  bar.onpointermove = e => {
    if (!bar.hasPointerCapture(e.pointerId)) return;
    const rect = split.getBoundingClientRect();
    resize(100*(e.clientX-rect.x)/rect.width);
  };
  bar.onlostpointercapture = saveSize;
  bar.ondblclick = () => { resize(36); saveSize(); };
  bar.onkeydown = e => {
    const delta = { ArrowLeft:-2, ArrowRight:2, Home:-100, End:100 }[e.key];
    if (delta) { e.preventDefault(); resize(Number(bar.getAttribute('aria-valuenow'))+delta); saveSize(); }
  };
  const options = [...theme.options];
  theme.value = options.find(item=>item.value===setting('theme'))?.value || 'graphite';
  root.dataset.theme = theme.value;
  theme.onchange = () => { root.dataset.theme = theme.value; setting('theme',theme.value); };
  function mode(value) {
    compose.dataset.mode = value;
    for (const [id,target,name,symbol] of [['min','mini','Minimize','−'],['max','wide','Maximize','□']]) {
      const control = $('#'+id+'-compose');
      const restore = value===target;
      control.title = restore?'Restore':name;
      control.setAttribute('aria-label',control.title);
      control.textContent = restore?'↙':symbol;
      control.onclick = () => mode(restore?'normal':target);
    }
    if (value==='mini') $('#min-compose').focus();
  }
  mode('normal');
  $('#compose-title').onclick = () => { if (compose.dataset.mode==='mini') mode('normal'); };
  const query = $('#palette input'), list = $('#command-list');
  let commands = [], index = 0;
  function highlight(i) {
    if (!list.children.length) return;
    index = (i+list.children.length)%list.children.length;
    [...list.children].forEach((el,n)=>el.classList.toggle('highlight',n===index));
    list.children[index].scrollIntoView({block:'nearest'});
  }
  query.oninput = () => {
    list.replaceChildren();
    for (const [name,run] of commands) {
      if (!name.toLowerCase().includes(query.value.toLowerCase().trim())) continue;
      const item = document.createElement('button');
      item.textContent = name;
      item.onclick = () => { palette.close(); run(); };
      list.append(item);
    }
    if (!list.children.length) list.textContent = 'No matching commands';
    highlight(0);
  };
  query.onkeydown = e => {
    if (e.key==='Enter') { e.preventDefault(); list.children[index]?.click(); }
    if (['ArrowUp','ArrowDown'].includes(e.key)) {
      e.preventDefault(); highlight(index+(e.key==='ArrowUp'?-1:1));
    }
  };
  $('#palette button').onclick = () => palette.close();
  $('#commands').onclick = () => {
    if (drawer.open) drawer.close();
    commands = [
      ['New message',()=>$('#compose').click()],
      ['Search mail',()=>{ delete root.dataset.reading; $('#search').focus(); }],
      ['Refresh mailbox',()=>$('#refresh').click()],
      ...[...$('#folders').children].map(el=>['Go to · '+el.title,()=>el.click()]),
      ...[...$('#accounts').children].map(el=>['Account · '+el.title,()=>el.click()]),
      ...options.map(opt=>['Theme · '+opt.label,()=>{ theme.value=opt.value; theme.onchange(); }]),
      ['Lock inbox',()=>$('#sign-out').click()]
    ];
    if (!matchMedia('(max-width:760px)').matches) commands.push([collapse.title,()=>collapse.click()]);
    query.value = '';
    palette.showModal();
    query.focus();
    query.oninput();
  };
  function shortcut(e) {
    if (root.hidden || e.defaultPrevented || root.querySelector('dialog:modal')) return;
    if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='k') {
      e.preventDefault(); $('#commands').click();
    } else if (e.key==='Escape' && compose.open && compose.dataset.mode!=='mini') {
      e.preventDefault(); $('#close-compose').click();
    }
  }
  document.addEventListener('keydown',shortcut);
  return { mode, dispose() {
    tablet.removeEventListener('change',syncSidebar);
    document.removeEventListener('keydown',shortcut);
  } };
}

export function bindSwipe(button,message,apply) {
  let origin, ignoreUntil=0;
  const entry=button.firstElementChild;
  button.addEventListener('click',e=>{
    if (e.detail && performance.now()<ignoreUntil) { e.preventDefault(); e.stopImmediatePropagation(); }
  },true);
  button.onpointerdown = e => {
    if (e.isPrimary && e.pointerType==='touch' && matchMedia('(max-width:760px)').matches)
      origin={x:e.clientX,y:e.clientY};
  };
  const reset=()=>{ origin=null; entry.style.translate=''; delete button.dataset.swipe; };
  button.onpointercancel=reset;
  button.onpointermove=e=>{
    if (!origin) return;
    const dx=e.clientX-origin.x;
    if (Math.abs(e.clientY-origin.y)>Math.abs(dx)+12) return reset();
    if (Math.abs(dx)<10) {entry.style.translate=''; delete button.dataset.swipe; return;}
    button.dataset.swipe=dx>0?(message.unread?'Read':'Unread'):(message.starred?'Unstar':'Star');
    entry.style.translate=Math.max(-86,Math.min(86,dx))+'px';
  };
  button.onpointerup=e=>{
    if (!origin) return;
    const dx=e.clientX-origin.x;
    reset();
    if (Math.abs(dx)>12) ignoreUntil=performance.now()+450;
    if (Math.abs(dx)>=64) apply(dx>0?{unread:!message.unread}:{starred:!message.starred});
  };
}

export function conversation(container,rows,current,choose) {
  if (rows.length<2) return;
  const details=document.createElement('details'), title=document.createElement('summary');
  details.className='thread';
  title.textContent='Conversation · '+rows.length+' messages';
  details.append(title);
  const date=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  for (const row of rows.slice().sort((a,b)=>new Date(a.date)-new Date(b.date))) {
    const item=document.createElement('button'), sender=document.createElement('strong');
    const when=document.createElement('time'), snippet=document.createElement('span');
    sender.textContent=row.from || 'Unknown';
    when.textContent=Number.isFinite(new Date(row.date).getTime())?date.format(new Date(row.date)):'';
    snippet.textContent=row.snippet || row.subject;
    snippet.dir='auto';
    item.append(sender,when,snippet);
    item.disabled=row.id===current;
    item.onclick=()=>choose(row);
    details.append(item);
  }
  container.replaceChildren(details);
}

export function gallery(items,show) {
  const controls=$('#image-control'), dialog=$('#image-dialog');
  let at=0, start;
  controls.hidden=items.length<=1;
  function open(index) {
    if (!items.length || index<0) return;
    at=index%items.length;
    controls.querySelector('span').textContent=(at+1)+' / '+items.length;
    show(items[at]);
  }
  const previous=()=>open(at+items.length-1), next=()=>open(at+1);
  $('#prev-img').onclick=previous;
  $('#next-img').onclick=next;
  dialog.onkeydown=e=>{
    if (e.key==='ArrowLeft') previous();
    if (e.key==='ArrowRight') next();
  };
  dialog.ontouchstart=e=>{ start=e.touches.length===1?e.touches[0].clientX:null; };
  dialog.ontouchend=e=>{
    if (start==null) return;
    const dx=e.changedTouches[0].clientX-start;
    if (Math.abs(dx)>60) (dx>0?previous:next)();
    start=null;
  };
  items.forEach(({frame,alt},i)=>{
    if (frame.closest('a,button')) return;
    frame.setAttribute('role','button');
    frame.setAttribute('aria-label','View '+(alt||'image'));
    frame.tabIndex=0;
    frame.onclick=()=>open(i);
    frame.onkeydown=e=>{ if (['Enter',' '].includes(e.key)) {e.preventDefault();open(i);} };
  });
  return {
    file:file=>open(items.findIndex(entry=>entry.file===file)),
    dispose() {
      dialog.onkeydown=dialog.ontouchstart=dialog.ontouchend=null;
      $('#prev-img').onclick=$('#next-img').onclick=null;
    }
  };
}
