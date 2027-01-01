// The repository's build step publishes a static JSON index and one file per
// digest. Only fetch firmware after an explicit Download or Flash action.
const $ = id => document.getElementById(id);
const names = { esp32: 'ESP32', bw16: 'BW16', other: 'Unassigned' };
const count = n => n + (n === 1 ? ' file' : ' files');
const path = item => './firmware/' + item.sha256 + '.bin';
const label = (tag, value, cls) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (value) node.textContent = value;
  return node;
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#' + name);
  svg.append(use);
  return svg;
}
function valid(item) {
  return item && Object.hasOwn(names, item.board) && typeof item.name === 'string' &&
    /\.bin$/i.test(item.name) && typeof item.group === 'string' &&
    (item.description == null || typeof item.description === 'string') &&
    Number.isSafeInteger(item.size) && item.size > 0 && /^[0-9a-f]{64}$/.test(item.sha256) &&
    (item.offset == null || (Number.isInteger(item.offset) && item.offset >= 0 && item.offset <= 0xffffffff));
}

export async function verifiedFile(item) {
  if (!valid(item)) throw Error('Invalid firmware record.');
  const response = await fetch(path(item), { redirect: 'error' });
  if (!response.ok) throw Error('Firmware is unavailable. Refresh the library and retry.');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== item.size) throw Error('File size mismatch. Refresh the library.');
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
  if (hex !== item.sha256) throw Error('SHA-256 mismatch. The file was not loaded.');
  return new File([bytes], item.name, { type: 'application/octet-stream' });
}

export function createLibrary({ prepare, size }) {
  let records, board = '', loading = false, choosing = false;
  const cards = document.querySelectorAll('[data-board]');
  const catalog = $('catalog');
  const search = $('search');
  // A description can fit on desktop but wrap on a phone or after the font loads.
  const noteSizes = new ResizeObserver(entries => {
    for (const { target: note } of entries) {
      if (!note.clientHeight || note.classList.contains('expanded')) continue;
      note.nextElementSibling.hidden = note.scrollHeight <= note.clientHeight + 1;
    }
  });
  function addNote(info, description) {
    const preview = description.replace(/\n\s*\n/g, '\n');
    const note = label('p', preview, 'firmware-note');
    note.id = 'firmware-note-' + catalog.childElementCount;
    const toggle = label('button', '', 'plain note-toggle');
    toggle.type = 'button';
    toggle.hidden = true;
    toggle.setAttribute('aria-controls', note.id);
    function expand(open) {
      note.textContent = open ? description : preview;
      note.classList.toggle('expanded', open);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.replaceChildren(open ? 'Show less' : 'Read more', icon('chevron'));
    }
    expand(false);
    toggle.onclick = () => {
      const open = !note.classList.contains('expanded');
      expand(open);
      if (!open && info.getBoundingClientRect().top < 0) {
        info.scrollIntoView({ block: 'nearest' });
      }
    };
    info.append(note, toggle);
    noteSizes.observe(note);
  }
  function error(message = '') {
    $('catalog-error').textContent = message;
    $('catalog-error').hidden = !message;
  }
  function pickButton(list, group = false) {
    const button = label('button', '', 'primary small');
    const action = group ? 'Flash all' : 'Flash';
    button.append(icon('bolt'), action);
    button.type = 'button';
    button.setAttribute('aria-label', action + ' · ' + (group ? list[0].group : list[0].name));
    button.onclick = async () => {
      if (choosing) return;
      choosing = true;
      error();
      button.textContent = 'Loading…';
      catalog.setAttribute('aria-busy', 'true');
      for (const el of [...cards, search, $('clear-filter'), ...catalog.querySelectorAll('button')]) el.disabled = true;
      try {
        await prepare(list);
      } catch (e) {
        error(e.message || String(e));
      } finally {
        choosing = false;
        catalog.setAttribute('aria-busy', 'false');
        for (const el of [...cards, search, $('clear-filter'), ...catalog.querySelectorAll('button')]) el.disabled = false;
        button.replaceChildren(icon('bolt'), action);
      }
    };
    return button;
  }
  function empty(title, action, onClick) {
    const box = label('div', '', 'library-empty');
    const button = label('button', action, 'plain');
    button.onclick = onClick;
    box.append(icon('folder'), label('strong', title), button);
    catalog.replaceChildren(box);
  }
  function row(title, details, cls, description) {
    const line = label('div', '', cls);
    const info = label('div', '', 'file-label');
    info.append(label('strong', title), label('small', details));
    if (description) addNote(info, description);
    const actions = label('div', '', 'library-actions');
    line.append(icon(cls === 'release' ? 'folder' : 'bin-file'), info, actions);
    catalog.append(line);
    return actions;
  }
  function draw() {
    if (!records) return;
    const query = search.value.trim().toLowerCase();
    const groups = new Map();
    for (const item of records) {
      if (board && board !== item.board) continue;
      const key = JSON.stringify([item.board, item.group]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    for (const card of cards) {
      card.setAttribute('aria-pressed', card.dataset.board === board);
    }
    $('esp-total').textContent = count(records.filter(x => x.board === 'esp32').length);
    $('bw-total').textContent = count(records.filter(x => x.board === 'bw16').length);
    $('collection-title').textContent = board ? names[board] + ' firmware' : 'Firmware files';
    $('clear-filter').hidden = !board;
    noteSizes.disconnect();
    catalog.replaceChildren();
    for (const group of groups.values()) {
      const first = group[0];
      const visible = group.filter(item =>
        [names[item.board], item.group, item.name, item.description].join(' ').toLowerCase().includes(query));
      if (!visible.length) continue;
      if (first.group) {
        const info = names[first.board] + ' · ' + count(visible.length);
        const actions = row(first.group, info, 'release');
        // Never stage an implicit subset of a multi-BIN release after a search.
        if (group.length > 1 && visible.length === group.length && first.board !== 'other') {
          actions.append(pickButton(group, true));
        }
      }
      for (const item of visible) {
        let detail = names[item.board] + ' · ' + size(item.size);
        if (item.offset != null) detail += ' · 0x' + item.offset.toString(16).toUpperCase();
        const actions = row(item.name, detail, 'firmware-row ' + item.board, item.description);
        const download = label('a', '', 'catalog-link');
        download.href = path(item);
        download.download = item.name;
        download.title = 'Download ' + item.name;
        download.setAttribute('aria-label', download.title);
        download.append(icon('download'), label('span', 'Download'));
        actions.append(download);
        if (item.board !== 'other') actions.append(pickButton([item]));
      }
    }
    if (!catalog.childElementCount) {
      if (query) empty('No matching firmware', 'Clear search', () => { search.value = ''; draw(); });
      else empty(board ? 'No ' + names[board] + ' firmware yet' : 'No firmware published yet',
        'Flash a local BIN instead →', () => { location.hash = board || 'flasher'; });
    }
  }
  for (const card of cards) card.onclick = () => {
    board = card.dataset.board === board ? '' : card.dataset.board;
    error();
    draw();
  };
  $('clear-filter').onclick = () => { board = ''; error(); draw(); };
  search.oninput = () => { error(); draw(); };
  async function refresh() {
    if (loading || choosing || $('home').hidden || document.hidden) return;
    loading = true;
    try {
      const minute = Math.floor(Date.now() / 60000);
      const response = await fetch('./firmware/index.json?t=' + minute, { cache: 'no-store' });
      if (!response.ok) throw Error('Catalog unavailable.');
      const list = await response.json();
      if (!Array.isArray(list) || !list.every(valid)) throw Error('Invalid catalog.');
      if (!choosing && JSON.stringify(records) !== JSON.stringify(list)) {
        records = list;
        error();
        draw();
      }
    } catch {
      if (!records) empty('Could not load the firmware library', 'Retry', refresh);
      else error('The library could not refresh. Showing the last loaded version.');
    } finally {
      loading = false;
      if (!choosing) catalog.setAttribute('aria-busy', 'false');
    }
  }
  document.addEventListener('visibilitychange', refresh);
  setInterval(refresh, 60000);
  return refresh;
}
