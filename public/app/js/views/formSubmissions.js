// Submissions inbox for one form: search, inbox/spam folders, detail rows, bulk delete, export.
import { api } from '../api.js';
import { busy, copyText, dialog, fmt, h, toast } from '../dom.js';

const PAGE_SIZE = 25;
const SEARCH_DELAY_MS = 300;

function summary(data) {
  return Object.entries(data).slice(0, 3).map(([k, v]) => `${k}: ${v}`).join(' · ') || '(empty)';
}

function detailList(entries) {
  return h('dl', { class: 'kv' }, entries.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v === null || v === '' ? '—' : String(v))]));
}

export async function submissionsTab(ctx) {
  const { form } = ctx;
  const st = { spam: false, q: '', cursor: null, items: [], selected: new Set(), openId: null };
  const tbody = h('tbody');
  const more = h('button', { class: 'btn ghost', type: 'button', hidden: true }, 'Load more');
  const delSelected = h('button', { class: 'btn danger sm', type: 'button', disabled: true }, 'Delete selected');
  const folder = h('div', { class: 'seg', role: 'group', 'aria-label': 'Folder' });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search submissions…', 'aria-label': 'Search submissions' });
  const selectAll = h('input', { type: 'checkbox', 'aria-label': 'Select all loaded submissions' });

  let latestLoad = 0;
  async function load(reset) {
    const loadId = ++latestLoad;
    const qs = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (st.spam) qs.set('spam', '1');
    if (st.q) qs.set('q', st.q);
    if (!reset && st.cursor) qs.set('cursor', st.cursor);
    const result = await api(`/forms/${form.id}/submissions?${qs}`);
    if (loadId !== latestLoad) return; // a newer search, folder switch or page request superseded this one
    if (reset) { st.items = []; st.selected.clear(); st.openId = null; }
    st.items.push(...result.items);
    st.cursor = result.nextCursor;
    paint();
  }

  function removeItems(ids) {
    st.items = st.items.filter((s) => !ids.includes(s.id));
    ids.forEach((id) => st.selected.delete(id));
    paint();
  }

  async function toggleSpam(item, button) {
    await busy(button, async () => {
      await api(`/forms/${form.id}/submissions/${item.id}`, { method: 'PATCH', body: { isSpam: !item.isSpam } });
      toast(item.isSpam ? 'Moved to inbox.' : 'Moved to spam.');
      removeItems([item.id]);
    });
  }

  async function deleteIds(ids) {
    const ok = await dialog({ title: `Delete ${ids.length} submission${ids.length === 1 ? '' : 's'}?`, message: 'This cannot be undone. Export first if you might need them.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    try {
      const { deleted } = await api(`/forms/${form.id}/submissions/delete`, { method: 'POST', body: { ids } });
      toast(`Deleted ${deleted} submission${deleted === 1 ? '' : 's'}.`);
      removeItems(ids);
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  function detailRow(item) {
    const spamBtn = h('button', { class: 'btn ghost sm', type: 'button' }, item.isSpam ? 'Not spam — move to inbox' : 'Mark as spam');
    spamBtn.addEventListener('click', () => toggleSpam(item, spamBtn));
    const meta = [['Received', fmt.date(item.createdAt)], ['Page', item.referrer], ['Country', item.country], ['Browser', item.userAgent],
      ['Webhook', item.webhookStatus], ...(item.isSpam ? [['Spam reason', item.spamReason]] : [])];
    return h('tr', { class: 'detail' }, h('td', { colspan: '4' },
      detailList(Object.entries(item.data)),
      h('details', null, h('summary', { class: 'small muted' }, 'Details'), detailList(meta)),
      h('div', { class: 'toolbar', style: 'margin-top:12px' }, spamBtn,
        h('button', { class: 'btn ghost sm', type: 'button', onClick: () => copyText(JSON.stringify(item.data, null, 2), 'Copied as JSON') }, 'Copy JSON'),
        h('button', { class: 'btn danger sm', type: 'button', onClick: () => deleteIds([item.id]) }, 'Delete'))));
  }

  function row(item) {
    const checkbox = h('input', { type: 'checkbox', checked: st.selected.has(item.id), 'aria-label': 'Select submission', onClick: (e) => e.stopPropagation(),
      onChange: (e) => { if (e.target.checked) st.selected.add(item.id); else st.selected.delete(item.id); syncSelection(); } });
    const open = st.openId === item.id;
    const tr = h('tr', { class: open ? 'sub-row open' : 'sub-row', tabindex: '0', 'aria-expanded': String(open) },
      h('td', null, checkbox), h('td', { class: 'nowrap' }, fmt.ago(item.createdAt)),
      h('td', { class: 'summary' }, summary(item.data)), h('td', { class: 'hide-sm' }, item.country ?? ''));
    const toggle = () => { st.openId = open ? null : item.id; paint(); };
    tr.addEventListener('click', toggle);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    return open ? [tr, detailRow(item)] : [tr];
  }

  function syncSelection() {
    delSelected.disabled = st.selected.size === 0;
    delSelected.textContent = st.selected.size ? `Delete selected (${st.selected.size})` : 'Delete selected';
    selectAll.checked = st.items.length > 0 && st.selected.size === st.items.length;
  }

  function paint() {
    const emptyText = st.q ? 'No submissions match your search.' : st.spam ? 'No spam here. Nice.' : 'No submissions yet. Send a test from the Setup tab.';
    tbody.replaceChildren(...(st.items.length ? st.items.flatMap(row) : [h('tr', null, h('td', { colspan: '4', class: 'muted', style: 'text-align:center;padding:30px' }, emptyText))]));
    more.hidden = !st.cursor;
    folder.replaceChildren(...[['Inbox', false], ['Spam', true]].map(([label, spam]) => h('button', { type: 'button', 'aria-pressed': String(st.spam === spam),
      onClick: () => { if (st.spam !== spam) { st.spam = spam; load(true).catch((err) => toast(err.message, 'err')); } } }, label)));
    syncSelection();
  }

  let timer;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { st.q = search.value.trim(); load(true).catch((err) => toast(err.message, 'err')); }, SEARCH_DELAY_MS);
  });
  selectAll.addEventListener('change', () => { st.selected = new Set(selectAll.checked ? st.items.map((s) => s.id) : []); paint(); });
  delSelected.addEventListener('click', () => deleteIds([...st.selected]));
  more.addEventListener('click', () => busy(more, () => load(false)));
  const exportAs = (format) => location.assign(`/api/forms/${form.id}/export?format=${format}${st.spam ? '&spam=1' : ''}`);

  await load(true);
  return h('div', { class: 'stack', style: 'margin-top:16px' },
    h('div', { class: 'toolbar' }, folder, search, h('span', { class: 'spacer' }), delSelected,
      h('button', { class: 'btn ghost sm', type: 'button', onClick: () => exportAs('csv') }, '⤓ CSV'),
      h('button', { class: 'btn ghost sm', type: 'button', onClick: () => exportAs('json') }, '⤓ JSON')),
    h('div', { class: 'panel', style: 'padding:6px 10px;overflow-x:auto' },
      h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, h('th', { style: 'width:36px' }, selectAll), h('th', null, 'Received'), h('th', null, 'Submission'), h('th', { class: 'hide-sm' }, 'Country'))),
        tbody)),
    h('div', { style: 'text-align:center' }, more));
}
