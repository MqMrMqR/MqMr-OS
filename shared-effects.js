import { bindPointer } from './profile-details.js?v=09407c74da9a';
import { cursorTrail } from './cursor-trail.js?v=09407c74da9a';
import { normalizeAppearance } from './profile-appearance.js?v=09407c74da9a';
import { isLocalPreview } from './preview-mode.js?v=09407c74da9a';
import { url, publishableKey } from './mail-access.js?v=09407c74da9a';
import { saveMotion } from './page-motion.js?v=09407c74da9a';

export function sharedEffects(surface, magnetic) {
  bindPointer(surface,{magnetic});
  const setTrail = cursorTrail(surface,surface.querySelector(':scope > canvas'));
  let sequence = 0;
  function apply(value) {
    const style = normalizeAppearance(value);
    surface.dataset.effects = ['dots','spotlight','ripple'].filter(key=>style.effects[key]).join(' ');
    surface.style.setProperty('--focus-color',style.colors['focus-color']);
    setTrail(style);
    if (value) saveMotion(style.pageMotion);
  }
  async function refresh() {
    const id = ++sequence;
    try {
      if (isLocalPreview) return apply(JSON.parse(localStorage.getItem('mqr-profile-preview'))?.profile?.appearance);
      // Project only shared settings. In particular, Stealth never loads the profile or links.
      const select = ['pageMotion','effects','colors','trail'].map(k=>k+':payload->appearance->'+k).join(',');
      const response = await fetch(url+'/rest/v1/rpc/read_public_profile?'+new URLSearchParams({select}),{
        headers:{apikey:publishableKey},cache:'no-store',signal:AbortSignal.timeout(4500)
      });
      if (!response.ok) return;
      const [value] = await response.json();
      if (id===sequence) apply(value);
    } catch { /* The profile service is independent of access and file transfers. */ }
  }
  apply();
  refresh();
  window.addEventListener('storage',e=>{if(e.key==='mqr-profile-published') refresh();});
  window.addEventListener('mqr-effects',e=>{ sequence++; apply(e.detail); });
}
