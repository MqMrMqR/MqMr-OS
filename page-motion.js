// Public display preferences only. Never cache snapshots or private page content.
const key = 'mqr.page-motion';
const starts = {
  fade: {},
  lift: {transform:'translateY(16px)'},
  glide: {transform:'translateX(-24px)'},
  zoom: {transform:'scale(.962)'},
  focus: {filter:'blur(5px)',transform:'scale(.988)'},
  reveal: {clipPath:'inset(0 0 100% 0 round 18px)'}
};
export function normalizeMotion(value) {
  return {
    style: value?.style === 'off' || (typeof value?.style==='string' && Object.hasOwn(starts,value.style)) ? value.style : 'lift',
    duration: Number.isFinite(value?.duration) ? Math.max(140,Math.min(650,Math.round(value.duration))) : 320
  };
}
export function saveMotion(value) {
  try { localStorage.setItem(key, JSON.stringify(normalizeMotion(value))); } catch {}
}
function readMotion() {
  try { return normalizeMotion(JSON.parse(localStorage.getItem(key))); }
  catch { return normalizeMotion(); }
}
const running = new WeakMap();
export function enter(element, options=readMotion(), compact=false) {
  if (!element?.animate) return;
  running.get(element)?.cancel();
  const {style,duration} = normalizeMotion(options);
  if (style==='off' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const start = starts[style];
  const end = {opacity:1};
  if (start.transform) end.transform='none';
  if (start.filter) end.filter='none';
  if (start.clipPath) end.clipPath='inset(0 0 0 0 round 0px)';
  const animation = element.animate([{opacity:0,...start},end],{
    duration: compact ? Math.round(duration * .72) : duration, easing:'cubic-bezier(.2,.75,.24,1)'
  });
  running.set(element,animation);
}

if (typeof document !== 'undefined' && document.body?.matches('.privacy-page')) {
  enter(document.querySelector('main'));
}
