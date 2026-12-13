import { bindPointer } from './profile-details.js?v=studio';
import { normalizeAppearance } from './profile-appearance.js?v=studio';
import { cursorTrail } from './cursor-trail.js';

bindPointer(document.body);
cursorTrail(document.body, document.querySelector('canvas'))(normalizeAppearance());
