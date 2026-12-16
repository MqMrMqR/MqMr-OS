import { bindPointer } from './profile-details.js?v=82963c910948';
import { cursorTrail } from './cursor-trail.js?v=82963c910948';
import { normalizeAppearance } from './profile-appearance.js?v=82963c910948';

const surface = document.querySelector('.workspace-surface');
// The live profile preview has its own canvas, pointer coordinates and colors.
surface.querySelector('#theme-preview')?.addEventListener('pointermove', event => {
  event.stopPropagation();
  surface.removeAttribute('data-profile-pointer');
}, { passive: true });

bindPointer(surface, { magnetic: false });
cursorTrail(surface, surface.querySelector(':scope > canvas'))(normalizeAppearance());
