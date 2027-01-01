import init, * as wasm from './flasher.js?v=0.2.0';
import { SerialLink } from './serial.js';
import { createLibrary, verifiedFile } from './library.js?v=0.3.2';

const $ = id => document.getElementById(id);
const text = (id, value) => { $(id).textContent = value; };
const errorText = e => e?.message || String(e);
const hex = n => '0x' + n.toString(16).toUpperCase();
const supported = window.isSecureContext && !!navigator.serial;
const maxAddress = 16 * 1024 * 1024;
let ready = false, busy = false, active = '', link, loader, device, tab = 'activity';
const boards = {
  esp32: { files: [], baud: '115200', manual: false },
  bw16: { files: [], baud: '115200', manual: false }
};
let bw = location.hash.toLowerCase() === '#bw16';
let files = boards[bw ? 'bw16' : 'esp32'].files;
let issue = '', toastTimer, transfer, removed = false;
let importing = false;

function size(n) {
  const i = n >= 1048576 ? 2 : n >= 1024 ? 1 : 0;
  return Number((n / 1024 ** i).toFixed(2)) + [' B', ' KiB', ' MiB'][i];
}
function log(message, type = '') {
  const line = document.createElement('div');
  const time = document.createElement('time');
  time.textContent = '[' + new Date().toTimeString().slice(0, 8) + ']';
  const span = document.createElement('span');
  span.textContent = message;
  span.className = type;
  line.append(time, span);
  $('log').append(line);
  if ($('log').childElementCount > 400) $('log').firstChild.remove();
  $('log').scrollTop = $('log').scrollHeight;
}
function toast(message) {
  clearTimeout(toastTimer);
  text('toast', message);
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4100);
}
function status(id, label, cls = '') {
  $(id).className = 'status ' + cls;
  $(id).querySelector('span').textContent = label;
  $(id).title = label;
}
function selectTab(name) {
  tab = name;
  const isLog = tab === 'activity';
  $('activity').setAttribute('aria-pressed', isLog);
  $('monitor').setAttribute('aria-pressed', !isLog);
  $('log').hidden = !isLog;
  $('serial').hidden = isLog;
  const pane = $(isLog ? 'log' : 'output');
  pane.scrollTop = pane.scrollHeight;
}
function render() {
  const connected = !!device;
  const monitor = active === 'monitor';
  const locked = busy || !ready || !supported;
  const invalid = locked || !connected || !files.length || !!issue;
  for (const id of Object.keys(boards)) {
    $(id).disabled = busy || !!active;
    $(id).setAttribute('aria-pressed', (id === 'bw16') === bw);
    $(id).title = active ? 'Disconnect before switching boards' : '';
  }
  $('esp-guide').hidden = $('erase').hidden = bw;
  $('bw-guide').hidden = $('sector-hint').hidden = !bw;
  text('file-hint', bw ? 'BW16 boot files, combined Image2 or merged BIN' : 'Single or multiple firmware files');
  $('connect').disabled = locked;
  $('connect').querySelector('span').textContent =
    connected || monitor ? 'Disconnect' : busy ? 'Connecting…' : 'Connect device';
  $('connect').classList.toggle('primary', !connected && !monitor);
  $('baud').disabled = busy || connected || monitor;
  $('options').hidden = connected;
  $('options').disabled = busy || monitor;
  $('reset').hidden = !connected;
  $('reset').disabled = busy;
  $('flash').disabled = $('verify').disabled = invalid;
  $('erase').disabled = bw || locked || !connected || device.size > maxAddress;
  $('auto-verify').disabled = $('auto-reset').disabled = busy;
  $('listen').disabled = busy || !supported;
  $('monitor-baud').disabled = busy || monitor;
  $('send').disabled = $('message').disabled = busy || !monitor;
  text('listen', monitor ? 'Stop monitor' : 'Start monitor');
  text('monitor-info', monitor ? 'Listening' : 'Monitor stopped');
  for (const input of document.querySelectorAll('#list input,#list button,#browse,#add,#picker')) {
    input.disabled = busy || !ready;
  }
  text('capacity', connected ? size(device.size) : '—');
  if (connected) {
    status('connection', 'Connected', 'good');
    text('heading', device.chip);
    text('detail', size(device.size) + ' flash  ·  JEDEC ' + device.jedec + '  ·  ' + link.baud + ' baud');
  } else if (monitor) {
    status('connection', 'Connected', 'good');
    text('heading', 'Serial monitor');
    text('detail', 'Monitoring your device at ' + link.baud + ' baud.');
  } else {
    status('connection', busy ? 'Connecting' : 'Disconnected', busy ? 'waiting' : '');
    text('heading', bw ? 'Connect your BW16' : 'Connect your ESP32');
    text('detail', bw ? 'RTL8720DN · Hold BOOT, tap RESET, then release BOOT.' :
      $('manual').checked ? 'Enter download mode manually, then connect via USB.' :
      'Select a baud rate and connect your device via USB.');
  }
}

function switchBoard(id) {
  if (busy || active || bw === (id === 'bw16')) return;
  const previous = boards[bw ? 'bw16' : 'esp32'];
  previous.baud = $('baud').value;
  previous.manual = $('manual').checked;
  bw = id === 'bw16';
  files = boards[id].files;
  $('baud').value = boards[id].baud;
  $('manual').checked = boards[id].manual;
  $('toast').hidden = true;
  clearProgress();
  displayFiles();
  selectTab('activity');
  log(bw ? 'BW16 selected. Realtek RAM loader included. Offsets come from BIN headers.' :
    'ESP32 selected. Check the offsets against your build.');
}
for (const id of Object.keys(boards)) $(id).onclick = () => {
  switchBoard(id);
  history.replaceState(null, '', '#' + id);
};
function route() {
  const target = location.hash.slice(1).toLowerCase();
  const tool = ['esp32', 'bw16', 'flasher'].includes(target);
  if (importing || busy) {
    history.replaceState(null, '', $('home').hidden ? (bw ? '#bw16' : '#esp32') : '#library');
    toast('Wait until the current operation finishes.');
    return;
  }
  if (tool && target !== 'flasher' && bw !== (target === 'bw16')) {
    if (!active) switchBoard(target);
    else {
      history.replaceState(null, '', bw ? '#bw16' : '#esp32');
      toast('Disconnect before switching boards.');
    }
  }
  if (target === 'flasher') history.replaceState(null, '', bw ? '#bw16' : '#esp32');
  $('home').hidden = tool;
  $('flasher-view').hidden = $('engine').hidden = $('engine-divider').hidden = !tool;
  $('home-link').removeAttribute('aria-current');
  $('tool-link').removeAttribute('aria-current');
  $(tool ? 'tool-link' : 'home-link').setAttribute('aria-current', 'page');
  document.title = tool ? 'VALZ Web Flasher' : 'VALZ Firmware Library';
  if (!tool) refreshLibrary();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

function confirmReplacement(id) {
  const box = $('replace-queue');
  text('replace-text', 'Replace the current ' + id.toUpperCase() +
    ' queue with the selected firmware? This only changes the list in your browser.');
  box.returnValue = 'cancel';
  return new Promise(resolve => {
    box.onclose = () => resolve(box.returnValue === 'replace');
    box.showModal();
  });
}
async function prepareLibraryFiles(list) {
  const id = list[0].board;
  const isBW = id === 'bw16';
  if (busy || !ready || importing) throw Error('Wait for the flasher to be ready.');
  if (active && (active !== 'loader' || isBW !== bw)) {
    throw Error('Disconnect the current device in Web Flasher before loading these files.');
  }
  const total = list.reduce((n, entry) => n + entry.size, 0);
  if (total > (device?.size ?? (isBW ? 4194304 : maxAddress)) || total > maxAddress) {
    throw Error('The selected files exceed the flash capacity.');
  }
  importing = true;
  try {
    if (boards[id].files.length && !await confirmReplacement(id)) return;
    const entries = [];
    for (const item of list) {
      const file = await verifiedFile(item);
      const entry = { file, edited: item.offset != null };
      if (isBW) {
        entry.offset = hex(wasm.bw16_offset(new Uint8Array(await file.slice(0, 32).arrayBuffer())));
      } else {
        // Never assume offset zero for a catalog file with an unfamiliar name.
        entry.offset = entry.edited ? hex(item.offset) : suggested(file.name, false);
      }
      entries.push(entry);
    }
    if (busy) throw Error('Serial operation in progress. Try again.');
    switchBoard(id);
    files.splice(0, files.length, ...entries);
    clearProgress();
    displayFiles();
    selectTab('activity');
    log('Library · SHA-256 checked for ' + entries.length + ' BIN file(s). Check offsets before flashing.', 'success');
    history.pushState(null, '', '#' + id);
  } finally {
    importing = false;
  }
  route();
}
const refreshLibrary = createLibrary({ prepare: prepareLibraryFiles, size });

function suggested(name, first) {
  const stem = name.toLowerCase().slice(0, -4);
  if (/(merged|factory|combined)/.test(stem)) return '0x0';
  if (/bootloader$/.test(stem)) return device ? hex(device.boot) : '';
  if (/(partitions|partition[-_]table)$/.test(stem)) return '0x8000';
  if (/boot_app0$/.test(stem)) return '0xE000';
  if (/(^|[._-])(app|application|firmware)$/.test(stem)) return '0x10000';
  return first ? '0x0' : '';
}
function address(entry) {
  const v = entry.offset.trim();
  if (!/^(0x[0-9a-f]+|[0-9]+)$/i.test(v) || Number(v) > 0xffffffff) return null;
  return Number(v);
}
function validateFiles() {
  issue = '';
  const offsets = files.map(address);
  const sizes = files.map(entry => entry.file.size);
  files.forEach(({ input }, i) => input.setAttribute('aria-invalid', offsets[i] === null));
  if (bw && files.some(f => f.error)) issue = files.find(f => f.error).error;
  else if (bw && offsets.includes(null)) issue = 'Checking BW16 image headers…';
  else if (offsets.includes(null)) issue = 'Enter every offset in hex (0x1000) or decimal bytes.';
  else if (sizes.some(n => n > 0xffffffff)) issue = 'File exceeds addressable flash.';
  else if (ready && files.length) {
    try { wasm.validate(new Uint32Array(offsets), new Uint32Array(sizes), device?.size ?? (bw ? 4194304 : maxAddress)); }
    catch (e) { issue = errorText(e); }
  }
  text('file-error', issue);
  $('file-error').hidden = !issue;
  text('size', size(sizes.reduce((a, b) => a + b, 0)));
  render();
}
function displayFiles() {
  text('count', files.length);
  $('queue').hidden = !files.length;
  $('browse').hidden = !!files.length;
  $('list').replaceChildren();
  files.forEach((entry, i) => {
    // Only a bootloader suggestion depends on the detected target. Removing
    // another file must never silently move an existing segment to address 0.
    if (!bw && (entry.offset === undefined || (!entry.edited && /bootloader[.]bin$/i.test(entry.file.name)))) {
      entry.offset = suggested(entry.file.name, i === 0);
    }
    const row = document.createElement('div');
    row.className = 'file';
    const name = document.createElement('span');
    name.textContent = name.title = entry.file.name;
    const bytes = document.createElement('small');
    bytes.textContent = size(entry.file.size);
    name.append(bytes);
    const input = entry.input = document.createElement('input');
    input.className = 'offset';
    input.spellcheck = false;
    input.placeholder = '0x…';
    input.value = entry.offset;
    input.readOnly = bw;
    if (bw) input.title = 'Standard BW16 offset from image header';
    input.setAttribute('aria-label', 'Offset for ' + entry.file.name);
    input.addEventListener('input', () => {
      entry.edited = true;
      entry.offset = input.value;
      clearProgress();
      validateFiles();
    });
    const remove = document.createElement('button');
    remove.className = 'plain';
    remove.title = 'Remove ' + entry.file.name;
    remove.setAttribute('aria-label', remove.title);
    remove.append(document.querySelector('#help-box button svg').cloneNode(true));
    remove.onclick = () => {
      files.splice(i, 1);
      clearProgress();
      displayFiles();
    };
    row.append(name, input, remove);
    $('list').append(row);
  });
  validateFiles();
}
async function addFiles(selected) {
  if (busy || !ready || !selected.length) return;
  if (Array.from(selected).some(file => !/\.bin$/i.test(file.name) || !file.size)) {
    toast('Choose non-empty .bin files only.');
    return;
  }
  const entries = Array.from(selected, file => ({ file, edited: false }));
  if (bw) {
    const queue = files;
    for (const entry of entries) entry.offset = '';
    queue.push(...entries);
    clearProgress();
    displayFiles();
    await Promise.all(entries.map(async entry => {
      try {
        const header = await entry.file.slice(0, 32).arrayBuffer();
        entry.offset = hex(wasm.bw16_offset(new Uint8Array(header)));
      } catch (e) {
        entry.error = entry.file.name + ' — ' + errorText(e);
      }
    }));
    if (queue === files) displayFiles();
    return;
  }
  files.push(...entries);
  clearProgress();
  displayFiles();
  log('Added ' + selected.length + (selected.length === 1 ? ' BIN file.' : ' BIN files.') + ' Check offsets against your build.');
}
$('add').onclick = $('browse').onclick = () => $('picker').click();
$('picker').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
for (const type of ['dragover','drop']) {
  window.addEventListener(type, e => e.preventDefault());
}
$('drop').ondragover = () => { if (!busy) $('drop').classList.add('hover'); };
$('drop').ondragleave = () => $('drop').classList.remove('hover');
$('drop').ondrop = e => { $('drop').classList.remove('hover'); addFiles(e.dataTransfer.files); };

function meter(label, value, cls = '') {
  text('phase', label);
  $('phase').className = cls;
  $('progress').value = value;
  text('percent', Math.floor(value) + '%');
}
function clearProgress() {
  transfer = null;
  meter('Progress', 0);
  text('speed', '0 KB/s');
}
function progress(phase, done, total, index) {
  const now = performance.now();
  const title = {prepare:'Erasing sectors',write:'Writing',verify:'Verifying',erase:'Erasing flash'}[phase];
  const label = title + (index ? ' ' + index + '/' + files.length : '');
  if (transfer.phase !== phase || transfer.index !== index) {
    log(title + (index ? ' · ' + files[index - 1].file.name : '') + '…');
    Object.assign(transfer, { phase, index, time: now, bytes: done, last: 0 });
  }
  if (bw && phase === 'prepare') {
    text('phase', label + ' · ' + Math.floor(100 * done / total) + '%');
    return;
  }
  if (phase === 'write' || (bw && phase === 'verify')) {
    if (done < total && now - transfer.last < 90) return;
    transfer.last = now;
    const speed = (done - transfer.bytes) / Math.max(1, now - transfer.time);
    text('speed', speed.toFixed(1) + ' KB/s');
  }
  const pct = 100 * done / total;
  const writeWeight = bw ? .5 : .95;
  const value = !transfer.autoVerify ? pct : phase === 'verify' ?
    100 * writeWeight + pct * (1 - writeWeight) : pct * writeWeight;
  meter(label, Math.min(99, value));
}

async function release() {
  const old = link;
  active = '';
  device = undefined;
  link = undefined;
  loader?.free();
  loader = undefined;
  try { await old?.close(); }
  catch (e) { if (!removed) log('Port close: ' + errorText(e), 'warning'); }
}
async function exclusive(task) {
  if (busy) return;
  busy = true;
  removed = false;
  render();
  try { await task(); }
  catch (e) {
    if (e?.name === 'NotFoundError') log('No port selected.');
    else {
      const msg = removed ? 'Device disconnected unexpectedly.' : errorText(e);
      log(msg, 'error');
      toast(msg);
      selectTab('activity');
      if (transfer) meter('Failed', $('progress').value, 'error');
    }
    await release();
  } finally {
    if (removed && link) await release();
    transfer = null;
    busy = false;
    validateFiles();
  }
}
async function connect() {
  if (active) {
    await release();
    log('Serial port closed.');
    return;
  }
  const port = await navigator.serial.requestPort();
  selectTab('activity');
  clearProgress();
  link = new SerialLink(port, progress);
  await link.open();
  log(bw ? 'Waiting for BW16 at 115200 baud. Hold BOOT and tap RESET if needed.' :
    'Port opened at 115200 baud. Synchronizing with ROM…');
  if (!$('manual').checked) {
    try { await link.boot(); }
    catch { log('Control signals unavailable. Enter download mode manually.', 'warning'); }
  }
  const baud = Number($('baud').value);
  loader = bw ? new wasm.Bw16(link) : new wasm.Flasher(link);
  const chip = bw ? await loader.connect(baud) : await loader.connect(baud, link.jtag);
  device = { chip, size: loader.size(), boot: loader.boot_offset?.(), jedec: hex(loader.jedec()) };
  active = 'loader';
  displayFiles();
  log((bw ? 'AmebaD loader ready' : chip + ' detected') + ' · ' + size(device.size) + ' flash · ' + link.baud + ' baud', 'success');
  if (device.size > maxAddress) {
    log('Only the first 16 MiB can be addressed. Full erase is disabled.', 'warning');
  }
}
async function resetBoard() {
  try { await loader.prepare_reset?.(); }
  catch (e) { log('Reset preparation: ' + errorText(e), 'warning'); }
  try {
    await link.reset();
    log(bw ? 'Reset signal sent. Press RESET if the board does not restart.' :
      'Reset signal sent. Reconnect if the USB port changes.');
  } catch {
    log('Automatic reset unavailable. Press RESET on the board.', 'warning');
    toast('Press RESET on the board.');
  }
}
function confirmOperation(mode) {
  const box = $('confirm-box');
  const erase = mode === 'erase';
  const target = device.chip + ' (' + size(device.size) + ')';
  const merged = bw && files.some(f => address(f) === 0 && f.file.size > 0x2000);
  text('confirm-title', erase ? 'Erase all flash?' : 'Confirm firmware write');
  text('warn', erase ?
    'All firmware, partitions and user settings on ' + target + ' will be permanently erased.' :
    bw ? target + ' · Check the sectors below. ' + (merged ?
      'This merged BIN replaces the bootloaders and system data at 0x2000–0x3FFF. Back up your board first. ' :
      files.some(f => address(f) < 0x6000) ? 'This changes boot code. Use files from the same build. ' :
        'An Image2 update requires compatible bootloaders. ') + 'Keep USB connected.' :
    'Check the offsets for ' + target + ' against your build. File names only suggest offsets. These entire sectors will be erased. Keep USB connected.');
  $('summary').replaceChildren();
  if (!erase) for (const entry of files) {
    const addr = address(entry);
    const end = addr + Math.ceil(entry.file.size / 4096) * 4096 - 1;
    const item = document.createElement('div');
    const range = document.createElement('code');
    range.textContent = hex(addr) + ' – ' + hex(end);
    item.textContent = entry.file.name + ' · ' + size(entry.file.size);
    item.append(range);
    $('summary').append(item);
  }
  text('approve', erase ? 'Erase all flash' : 'Flash firmware');
  $('approve').classList.toggle('danger', erase || merged);
  box.returnValue = 'cancel';
  return new Promise(resolve => {
    box.onclose = () => resolve(box.returnValue === 'confirm' && !removed);
    box.showModal();
  });
}
async function operate(mode) {
  if (!device || (bw && mode === 'erase') || (mode !== 'erase' && (issue || !files.length))) return;
  if (mode !== 'verify' && !await confirmOperation(mode)) return;
  selectTab('activity');
  clearProgress();
  loader.clear();
  // Stage and check the entire set in WASM before starting any erase.
  try {
    if (mode !== 'erase') {
      for (const entry of files) {
        const data = new Uint8Array(await entry.file.arrayBuffer());
        if (data.length !== entry.file.size) throw new Error('File changed. Add it again.');
        loader.add(address(entry), data);
      }
    }
  } catch (e) {
    loader.clear();
    log('No changes made. ' + errorText(e), 'error');
    toast(errorText(e));
    return;
  }
  if (removed) return;
  transfer = { autoVerify: mode === 'flash' && $('auto-verify').checked };
  meter('Checking device', 0);
  if (mode === 'erase') await loader.erase();
  else if (mode === 'verify') await loader.verify();
  else await loader.flash(transfer.autoVerify);
  const result = mode === 'erase' ? 'Erased and verified' : mode === 'verify' ? 'Verification passed' :
    transfer.autoVerify ? 'Flashed and verified' : 'Flash complete';
  meter(result, 100, 'success');
  log(result + '.', 'success');
  toast(result);
  loader.clear();
  transfer = null;
  if (mode === 'flash' && $('auto-reset').checked) {
    await resetBoard();
    await release();
  }
}

async function readMonitor(source) {
  const decoder = new TextDecoder();
  const output = $('output');
  let buffer = '', frame = 0;
  function draw() {
    frame = 0;
    if (source !== link) return;
    const bottom = output.scrollTop + output.clientHeight >= output.scrollHeight - 20;
    output.textContent = (output.textContent + buffer).slice(-65536);
    buffer = '';
    if (bottom) output.scrollTop = output.scrollHeight;
  }
  try {
    while (active === 'monitor' && source === link) {
      const data = await source.read();
      buffer = (buffer + decoder.decode(data, { stream:true })).slice(-65536);
      if (!frame) frame = requestAnimationFrame(draw);
    }
  } catch (e) {
    if (source === link) {
      log('Monitor stopped. ' + errorText(e), 'warning');
      toast('Serial stream closed.');
      await release();
      render();
    }
  }
}
async function toggleMonitor() {
  if (active === 'monitor') {
    await release();
    log('Serial monitor stopped.');
    return;
  }
  const baud = Number($('monitor-baud').value);
  if (active === 'loader') {
    await resetBoard();
    loader.free();
    loader = device = undefined;
    if (link.baud !== baud) await link.changeBaud(baud);
  } else {
    const port = await navigator.serial.requestPort();
    link = new SerialLink(port, progress);
    await link.open(baud);
  }
  active = 'monitor';
  text('output', '');
  log('Serial monitor started at ' + baud + ' baud.');
  void readMonitor(link);
}
$('send-line').onsubmit = async e => {
  e.preventDefault();
  if (active !== 'monitor' || busy) return;
  const suffix = { LF:'\n', CRLF:'\r\n', CR:'\r', None:'' }[$('ending').value];
  try {
    await link.write(new TextEncoder().encode($('message').value + suffix));
    $('message').value = '';
  } catch (err) { toast(errorText(err)); }
};
$('connect').onclick = () => exclusive(connect);
$('listen').onclick = () => exclusive(toggleMonitor);
$('reset').onclick = () => exclusive(async () => { await resetBoard(); await release(); });
for (const id of ['flash', 'erase', 'verify']) $(id).onclick = () => exclusive(() => operate(id));
for (const id of ['monitor', 'activity']) $(id).onclick = () => selectTab(id);
$('clear').onclick = () => $(tab === 'activity' ? 'log' : 'output').replaceChildren();
$('copy').onclick = async () => {
  const data = tab === 'activity' ?
    [...$('log').children].map(row => [...row.children].map(c => c.textContent).join(' ')).join('\n') :
    $('output').textContent;
  try { await navigator.clipboard.writeText(data); toast('Copied to clipboard.'); }
  catch { toast('Clipboard unavailable. Select and copy the text manually.'); }
};
$('guide').onclick = () => $($('home').hidden ? 'help-box' : 'library-guide').showModal();
$('options').onclick = () => $('options-box').showModal();
$('manual').onchange = render;
for (const button of document.querySelectorAll('[data-close]')) button.onclick = () => button.closest('dialog').close();
navigator.serial?.addEventListener('disconnect', e => {
  if (e.target !== link?.port && (!e.port || e.port !== link?.port)) return;
  removed = true;
  if ($('confirm-box').open) $('confirm-box').close('cancel');
  if (!busy) void exclusive(async () => {
    log('USB device removed.', 'warning');
    await release();
  });
});
window.addEventListener('beforeunload', e => {
  if (transfer) { e.preventDefault(); e.returnValue = ''; }
});

render();
route();
try {
  await init({ module_or_path: new URL('./flasher_bg.wasm?v=0.2.0', import.meta.url) });
  ready = true;
  status('engine', 'WASM ready', 'good');
  log('Rust / WebAssembly engine initialized.', 'success');
  if (!supported) {
    const msg = 'Web Serial is unavailable. Use Chrome or Edge on desktop over HTTPS or localhost.';
    text('notice', msg);
    $('notice').hidden = false;
    log(msg, 'warning');
  } else log('Web Serial available. Waiting for a device…');
  validateFiles();
} catch (e) {
  status('engine', 'Engine offline');
  text('notice', 'Unable to load the WASM engine. Reload the page to try again.');
  $('notice').hidden = false;
  log(errorText(e), 'error');
}
