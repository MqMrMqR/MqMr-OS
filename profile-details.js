export function bindProfileDetails(root, { preview = false, onCopy } = {}) {
  const surface = root.querySelector('.preview-surface') || root;
  const signature = root.querySelector('.profile-signature');
  const clock = root.querySelector('.profile-clock');
  const list = root.querySelector('.profile-list');
  const note = root.querySelector('.profile-note-reveal');
  const avatar = root.querySelector('.profile-avatar');
  const portrait = avatar.querySelector('img');
  const originalPhoto = portrait.src;
  let clock24Hour = false;
  let timeTimer;
  let copyTimer, photoIndex = 0;
  let command = '';
  let lastKey = 0;
  let displayName = '';

  function updateTime() {
    clearTimeout(timeTimer);
    const now = new Date();
    clock.textContent = 'LA ' + new Intl.DateTimeFormat(undefined, {
      timeZone: 'America/Los_Angeles',
      hour: 'numeric',
      minute: '2-digit',
      hourCycle: clock24Hour ? 'h23' : 'h12'
    }).format(now);
    timeTimer = setTimeout(updateTime, 60000 - now.getTime() % 60000);
  }

  function accountPhotos() {
    const sources = [...list.querySelectorAll('li:not([hidden]) .profile-photo[src]')].map(image => image.src);
    return [...new Set([originalPhoto, ...sources])];
  }

  list.addEventListener('click', async event => {
    const button = event.target.closest('.profile-copy');
    if (!button) return;
    clearTimeout(copyTimer);
    delete button.dataset.copied;
    try {
      await navigator.clipboard.writeText(button.dataset.username);
      if (!preview) onCopy?.();
      button.dataset.copied = 'true';
      button.textContent = '✓';
      button.setAttribute('aria-label', 'Discord username copied');
    } catch {
      button.textContent = '!';
      button.setAttribute('aria-label', 'Could not copy Discord username. Click to retry.');
    }
    copyTimer = setTimeout(() => {
      delete button.dataset.copied;
      button.textContent = '⧉';
      button.setAttribute('aria-label', 'Copy Discord username');
    }, 1500);
  });

  clock.addEventListener('click', () => {
    clock24Hour = !clock24Hour;
    updateTime();
  });

  avatar.addEventListener('click', async () => {
    const photos = accountPhotos();
    const next = new Image();
    const turn = ++photoIndex;
    next.src = photos[(photos.indexOf(portrait.src) + 1) % photos.length];
    try { await next.decode(); } catch { return; }
    if (turn !== photoIndex || !accountPhotos().includes(next.src)) return;
    if (matchMedia('(prefers-reduced-motion: no-preference)').matches) {
      const overlay = portrait.cloneNode();
      overlay.classList.add('portrait-overlay');
      avatar.append(overlay);
      overlay.animate([{opacity: 1}, {opacity: 0}], {duration: 260, easing: 'ease-out'}).finished.then(() => overlay.remove());
    }
    portrait.src = next.src;
  });

  bindPointer(surface);
  const resetTilt = () => avatar.style.removeProperty('transform');
  avatar.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse' || !avatar.closest('[data-effects~=tilt]') ||
        matchMedia('(prefers-reduced-motion: reduce)').matches) return resetTilt();
    const r = avatar.getBoundingClientRect();
    const x = (e.clientX-r.left)/r.width-.5, y = (e.clientY-r.top)/r.height-.5;
    avatar.style.transform = 'perspective(380px) rotateX('+(-y*15)+'deg) rotateY('+(x*15)+'deg)';
  });
  avatar.addEventListener('pointerleave',resetTilt);

  if (preview) surface.tabIndex = 0;
  (preview ? root : document).addEventListener('keydown', event => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.repeat || event.key.length !== 1 ||
        event.target.closest('input, textarea, select, [contenteditable], dialog')) return;
    if (Date.now() - lastKey > 1200) command = '';
    lastKey = Date.now();
    command = (command + event.key.toLowerCase()).slice(-5);
    if (command !== 'about') return;
    note.textContent = '// You found ' + displayName + '’s hidden note.';
    note.hidden = false;
    command = '';
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) updateTime();
  });
  updateTime();

  return (name, footer = '') => {
    const discord = list.querySelector('[data-profile="discord"]');
    const row = discord?.parentElement;
    const username = discord?.querySelector('strong:not([hidden])')?.textContent.trim();
    let copy = row?.querySelector('.profile-copy');
    if (username && !row.hidden) {
      if (!copy) {
        copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'profile-copy';
        copy.addEventListener('pointermove', event => {
          if (event.pointerType !== 'mouse') return;
          const box = copy.getBoundingClientRect();
          copy.style.setProperty('--copy-x', (event.clientX - box.left - box.width/2)*.15+'px');
          copy.style.setProperty('--copy-y', (event.clientY - box.top - box.height/2)*.15+'px');
        });
        copy.addEventListener('pointerleave', () => {
          copy.style.removeProperty('--copy-x');
          copy.style.removeProperty('--copy-y');
        });
        row.append(copy);
      }
      if (copy.dataset.username !== username) {
        copy.dataset.username = username;
        copy.textContent = '⧉';
        copy.setAttribute('aria-label', 'Copy Discord username');
        copy.title = 'Copy Discord username';
      }
    } else {
      copy?.remove();
    }
    const photos = accountPhotos();
    avatar.disabled = photos.length < 2;
    if (!photos.includes(portrait.src)) portrait.src = originalPhoto;
    displayName = name;
    signature.dir = 'auto';
    signature.textContent = (footer.trim() || '© {name} {year}').replace(/\{(name|year)\}/g,
      (_,key) => key==='name' ? name : String(new Date().getFullYear()));
  };
}

export function bindPointer(surface, { magnetic = true } = {}) {
  const finePointer = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
  surface.addEventListener('pointerdown', event => {
    if (event.target.closest('.preview-surface') && !surface.matches('.preview-surface')) return;
    if (event.button!==0 || !event.isPrimary || !surface.closest('[data-effects~=ripple]') ||
        event.target.closest('input,select,textarea,dialog,[contenteditable]') ||
        matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const dot = document.createElement('i');
    dot.className = 'click-wave';
    dot.setAttribute('aria-hidden','true');
    const rect = surface.getBoundingClientRect();
    dot.style.left = event.clientX-rect.left+'px';
    dot.style.top = event.clientY-rect.top+'px';
    surface.append(dot);
    dot.animate([{opacity:.28,transform:'scale(.15)'},{opacity:0,transform:'scale(1)'}],
      {duration:360,easing:'ease-out'}).finished.finally(()=>dot.remove());
  });
  let pointerIdleTimer;
  function hidePointerEffects() {
    clearTimeout(pointerIdleTimer);
    surface.removeAttribute('data-profile-pointer');
  }

  surface.addEventListener('pointermove', event => {
    if (!finePointer.matches || event.pointerType !== 'mouse') return;
    const box = surface.getBoundingClientRect();
    surface.style.setProperty('--profile-x', (event.clientX - box.left) + 'px');
    surface.style.setProperty('--profile-y', (event.clientY - box.top) + 'px');
    surface.setAttribute('data-profile-pointer', '');
    clearTimeout(pointerIdleTimer);
    pointerIdleTimer = setTimeout(hidePointerEffects, 850);
  }, { passive: true });
  surface.addEventListener('pointerleave', hidePointerEffects);
  window.addEventListener('blur', hidePointerEffects);
  finePointer.addEventListener('change', hidePointerEffects);

  if (magnetic) for (const button of surface.querySelectorAll('.masthead-actions > *, .wordmark')) {
    button.addEventListener('pointerleave', () => {
      button.style.removeProperty('--profile-shift-x');
      button.style.removeProperty('--profile-shift-y');
    });
    button.addEventListener('pointermove', event => {
      if (!finePointer.matches || event.pointerType !== 'mouse') return;
      const box = button.getBoundingClientRect();
      button.style.setProperty('--edge-x', event.clientX - box.left + 'px');
      button.style.setProperty('--edge-y', event.clientY - box.top + 'px');
      const offset = (point, edge, size) => Math.max(-3, Math.min(3, (point - edge - size / 2) * .12)) + 'px';
      button.style.setProperty('--profile-shift-x', offset(event.clientX, box.left, box.width));
      button.style.setProperty('--profile-shift-y', offset(event.clientY, box.top, box.height));
    }, { passive: true });
  }

  document.addEventListener('visibilitychange', () => { if (document.hidden) hidePointerEffects(); });
}
