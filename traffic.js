import { request } from './connect.js?v=dec-2';

export function manageTraffic(owner) {
  const $ = selector => document.querySelector(selector);
  const panel = $('#traffic');
  const plot = $('#traffic-plot');
  const label = $('#traffic-label');
  const ranges = panel.querySelectorAll('.traffic-range button');
  const fmt = value => value.toLocaleString('en-US');
  let range = '24h', sequence = 0;
  function draw({ points, total }) {
    const axis = $('#traffic-axis');
    const peak = Math.max(1, ...points.map(p => p.views));
    const time = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'short',
      ...(range === '24h' && { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) });
    const names = points.map(p => time.format(new Date(p.time)));
    $('#total-views').textContent = fmt(total);
    $('#period-views').textContent = fmt(points.reduce((sum,p) => sum + p.views, 0));
    const focused = [...plot.children].indexOf(document.activeElement);
    const bars = points.map((p,i) => {
      const bar = document.createElement('button');
      const value = document.createElement('span');
      value.style.height = (100 * p.views / peak) + '%';
      bar.type = 'button';
      bar.append(value);
      bar.title = names[i] + ' · ' + fmt(p.views) + (p.views === 1 ? ' view' : ' views');
      bar.setAttribute('aria-label', bar.title);
      bar.onpointerenter = bar.onfocus = bar.onclick = () => {
        label.textContent = bar.title;
        plot.querySelector('[data-active]')?.removeAttribute('data-active');
        bar.dataset.active = '';
      };
      bar.onkeydown = event => {
        if (event.key === 'ArrowRight') bars[i+1]?.focus();
        if (event.key === 'ArrowLeft') bars[i-1]?.focus();
      };
      return bar;
    });
    plot.replaceChildren(...bars);
    if (focused >= 0) bars[focused]?.focus();
    else bars.at(-1).onfocus();
    axis.replaceChildren(...[names[0], names.at(-1)].map(text => {
      const span = document.createElement('span');
      span.textContent = text;
      return span;
    }));
  }
  async function update(reset = false) {
    const current = ++sequence;
    if (reset) {
      plot.replaceChildren();
      $('#traffic-axis').replaceChildren();
      $('#period-views').textContent = '—';
      label.textContent = 'Loading views…';
    }
    try {
      const data = await request({ op: 'traffic', range }, owner);
      if (current === sequence && !panel.hidden) draw(data);
    } catch { if (current === sequence) label.textContent = 'Could not update visits. Try Refresh.'; }
  }
  for (const button of ranges) button.onclick = () => {
    range = button.textContent;
    ranges.forEach(b => b.setAttribute('aria-pressed', String(b === button)));
    update(true);
  };
  $('#traffic-refresh').onclick = () => update();
  panel.hidden = false;
  setInterval(() => { if (document.body.dataset.section === 'analytics' && !document.hidden && !panel.hidden) update(); }, 60000);
}
