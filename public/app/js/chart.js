// Daily bar chart: one series, so no legend box (the panel title names it). Rounded data-ends anchored to the
// baseline, 2px gaps between bars, recessive grid, per-bar hover tooltip, and a screen-reader table view.
import { fmt, h, s } from './dom.js';

const W = 640, H = 190, PAD = { top: 10, right: 8, bottom: 24, left: 34 };
const GAP = 2, RADIUS = 4, DAY_MS = 86_400_000;

function fillDays(points, days) {
  const byDay = new Map(points.map((p) => [p.day, Number(p.count) || 0]));
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(Date.now() - i * DAY_MS).toISOString().slice(0, 10);
    out.push({ day, count: byDay.get(day) ?? 0 });
  }
  return out;
}

/** Rounds the axis top up to an even number so the half-way gridline lands on a whole value. */
function niceMax(value) {
  for (let pow = 1; ; pow *= 10) {
    for (const m of [4, 6, 8, 10]) if (m * pow >= value) return m * pow;
  }
}

/** Rounded top corners only, so the bar reads as anchored to the baseline. */
function barPath(x, y, w, hgt) {
  const r = Math.min(RADIUS, w / 2, hgt);
  return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
}

export function dailyChart(points, days, { label = 'Submissions per day' } = {}) {
  const series = fillDays(points, days);
  const max = niceMax(Math.max(...series.map((d) => d.count)));
  const plotW = W - PAD.left - PAD.right, plotH = H - PAD.top - PAD.bottom;
  const colW = plotW / series.length, barW = Math.max(2, colW - GAP);
  const y = (v) => PAD.top + plotH - (v / max) * plotH;
  const tip = h('div', { class: 'chart-tip', hidden: true });
  const wrap = h('div', { class: 'chart' });

  const grid = s('g', { class: 'grid' }, [0, max / 2, max].map((v) => s('line', { x1: PAD.left, x2: W - PAD.right, y1: y(v), y2: y(v) })));
  const yAxis = s('g', { class: 'axis' }, [0, max / 2, max].map((v) => s('text', { x: PAD.left - 8, y: y(v) + 4, 'text-anchor': 'end' }, fmt.num(Math.round(v)))));
  const xIdx = [0, Math.floor(series.length / 2), series.length - 1];
  const xAxis = s('g', { class: 'axis' }, xIdx.map((i) => s('text', { x: PAD.left + i * colW + colW / 2, y: H - 6, 'text-anchor': i === 0 ? 'start' : i === series.length - 1 ? 'end' : 'middle' }, fmt.day(series[i].day))));

  const cols = series.map((d, i) => {
    const x = PAD.left + i * colW + GAP / 2;
    const top = y(d.count);
    const show = () => {
      tip.hidden = false;
      tip.replaceChildren(h('b', null, fmt.num(d.count)), `${d.count === 1 ? 'submission' : 'submissions'} · ${fmt.day(d.day)}`);
      const rect = wrap.getBoundingClientRect();
      tip.style.left = `${((x + barW / 2) / W) * rect.width}px`;
      tip.style.top = `${(Math.min(top, PAD.top + plotH - 4) / H) * rect.height}px`;
    };
    return s('g', { class: 'col', onMouseenter: show, onMouseleave: () => { tip.hidden = true; } },
      s('rect', { class: 'hit', x: PAD.left + i * colW, y: PAD.top, width: colW, height: plotH }),
      d.count > 0 ? s('path', { class: 'bar', d: barPath(x, top, barW, PAD.top + plotH - top) }) : null);
  });

  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${label}, last ${days} days. Total ${fmt.num(series.reduce((n, d) => n + d.count, 0))}.` }, grid, yAxis, xAxis, s('g', null, cols));
  const table = h('table', { class: 'sr-only' }, h('caption', null, label),
    h('thead', null, h('tr', null, h('th', null, 'Day'), h('th', null, 'Submissions'))),
    h('tbody', null, series.map((d) => h('tr', null, h('td', null, d.day), h('td', null, String(d.count))))));
  return append2(wrap, svg, tip, table);
}

function append2(el, ...children) {
  el.append(...children);
  return el;
}
