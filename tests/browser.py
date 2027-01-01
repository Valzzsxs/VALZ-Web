"""Run after scripts/build.sh with Playwright and Chromium available."""
import functools
import hashlib
import http.server
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import threading
from playwright.sync_api import sync_playwright, expect

root = pathlib.Path(__file__).resolve().parent.parent
rom = (root / 'tests' / 'rom.mjs').read_text().replace('export ', '')
ameba = (root / 'tests' / 'ameba.mjs').read_text().replace('export ', '')

# Inject only a virtual UART. The built UI, WASM and SerialLink are unchanged.
mock = """(() => {
""" + rom + ameba + """
const bw = window.bwTest = new Ameba(0x15);
window.bwImage = image;
const board = window.testRom = new Rom(targets[4], async bytes =>
  bytes.every(b=>b===255) ? await window.hashBlank(bytes.length) : await window.hashBytes([...bytes]));
const port = {
  getInfo() {
    return window.useBW ? {usbVendorId: 0x1a86, usbProductId: 0x7523}
                        : {usbVendorId: 0x303a, usbProductId: 0x1001};
  },
  async open(options) {
    if (window.useBW) await bw.changeBaud(options.baudRate);
    else board.speed = options.baudRate;
    this.readable = new ReadableStream({start(c) { port.rx = c; }});
    if (window.useBW) for (const chunk of bw.chunks.splice(0)) port.rx.enqueue(chunk);
    this.writable = new WritableStream({async write(p) {
      if (window.useBW) {
        await bw.write(p);
        for (const chunk of bw.chunks.splice(0)) port.rx.enqueue(chunk);
        return;
      }
      if (p[0] !== 192) { port.rx.enqueue(p); return; }
      await board.write(p);
      for (const chunk of board.chunks.splice(0)) port.rx.enqueue(chunk);
    }});
  },
  async setSignals(s) { (board.signals ||= []).push(s); },
  async close() {
    if (this.readable.locked || this.writable.locked) throw Error('Port still locked');
  }
};
const serial = new EventTarget();
serial.requestPort = async () => port;
Object.defineProperty(navigator, 'serial', {value:serial});
})();"""

def digest(data):
    return hashlib.md5(bytes(data)).hexdigest()

def file(name, data):
    return dict(name=name, mimeType='application/octet-stream', buffer=data)

with tempfile.TemporaryDirectory() as stage, sync_playwright() as p:
    # Native downloads bypass Playwright's page routes. Serve a private copy
    # of the built site so fixtures use actual URLs and never enter dist/.
    work = pathlib.Path(stage)
    site = shutil.copytree(root / 'dist', work / 'dist')
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(site))
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    browser = p.chromium.launch(executable_path=os.environ.get('CHROME_BIN'))
    page = browser.new_page(viewport={'width': 1366, 'height': 900})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.expose_function('hashBytes', digest)
    page.expose_function('hashBlank', lambda n: digest(b'\xff' * n))
    page.add_init_script(mock)
    find = page.locator
    click = page.click
    base = f'http://127.0.0.1:{server.server_port}/'
    page.goto(base)
    expect(find('#engine')).to_have_text('WASM ready')
    expect(find('#home')).to_be_visible()
    expect(find('#flasher-view')).to_be_hidden()
    expect(find('#catalog')).to_have_attribute('aria-busy', 'false')
    expect(find('#catalog-error')).to_be_hidden()
    click('#guide')
    expect(find('#library-guide')).to_be_visible()
    click('#library-guide button')

    (work / 'scripts').mkdir()
    script = shutil.copy2(root / 'scripts' / 'catalog.py', work / 'scripts')
    esp = work / 'firmware' / 'ESP32'
    bw = work / 'firmware' / 'BW16' / 'Board v1'
    esp.mkdir(parents=True)
    bw.mkdir(parents=True)
    (esp / '0x10000-Test #1.bin').write_bytes(b'1234')
    (esp / '0x10000-Test #1.txt').write_text('OLED 128x64\n<demo>', encoding='utf-8')
    (esp / 'bad.bin').write_bytes(b'0000')
    long_note = 'Display project\n\nSetup instructions\nLine three\nFinal detail'
    (esp / 'bad.txt').write_text(long_note, encoding='utf-8')
    for addr in (0, 0x4000, 0x6000):
        data = bytes(page.evaluate('addr => [...bwImage(addr)]', addr))
        (bw / f'part-{addr}.bin').write_bytes(data)
    subprocess.run([sys.executable, script], check=True)
    corrupted = site / 'firmware' / (hashlib.sha256(b'0000').hexdigest() + '.bin')
    corrupted.write_bytes(b'XXXX')
    page.reload()
    expect(find('#engine')).to_have_text('WASM ready')
    expect(find('.firmware-row')).to_have_count(5)
    toggle = find('.note-toggle:visible')
    note = find('.firmware-note').filter(has_text='Display project')
    for w in (320, 390, 680, 820, 1366):
        page.set_viewport_size(dict(width=w, height=900))
        assert page.evaluate('document.documentElement.scrollWidth') == w
        expect(toggle).to_have_count(1)
        expect(toggle).to_have_text('Read more')
        assert note.evaluate('n => n.scrollHeight > n.clientHeight')
        toggle.click()
        expect(toggle).to_have_text('Show less')
        expect(toggle).to_have_attribute('aria-expanded', 'true')
        assert note.text_content() == long_note
        assert note.evaluate('n => n.scrollHeight === n.clientHeight')
        toggle.click()
        expect(toggle).to_have_attribute('aria-expanded', 'false')
    find('#search').fill('final detail')
    expect(find('.firmware-row')).to_have_count(1)
    expect(toggle).to_have_text('Read more')
    find('#search').fill('oled')
    expect(toggle).to_have_count(0)
    expect(find('.firmware-row')).to_have_count(1)
    expect(find('.firmware-note')).to_have_text('OLED 128x64\n<demo>')
    find('#search').fill('')
    click('[data-board="esp32"]')
    expect(find('.firmware-row')).to_have_count(2)
    with page.expect_download() as download:
        click('.esp32 .catalog-link')
    assert download.value.suggested_filename == '0x10000-Test #1.bin'
    assert download.value.path().read_bytes() == b'1234'
    click('button[aria-label="Flash · bad.bin"]')
    expect(find('#catalog-error')).to_contain_text('SHA-256')
    expect(find('#count')).to_have_text('0')
    click('button[aria-label="Flash · 0x10000-Test #1.bin"]')
    expect(find('#flasher-view')).to_be_visible()
    expect(find('.offset')).to_have_value('0x10000')
    expect(find('#connection')).to_have_text('Disconnected')
    click('#home-link')
    click('button[aria-label="Flash · 0x10000-Test #1.bin"]')
    click('#replace-queue button[value="cancel"]')
    expect(find('#home')).to_be_visible()
    click('[data-board="bw16"]')
    find('#search').fill('part-0')
    expect(find('.firmware-row')).to_have_count(1)
    expect(find('.release button')).to_have_count(0)
    find('#search').fill('')
    click('.release button')
    expect(find('#heading')).to_have_text('Connect your BW16')
    assert find('.offset').evaluate_all('xs=>xs.map(x=>x.value)') == ['0x0', '0x4000', '0x6000']
    assert page.evaluate('!testRom.calls.length && !bwTest.erased.length')
    shutil.rmtree(work / 'firmware')
    subprocess.run([sys.executable, script], check=True)
    click('#home-link')
    expect(find('.library-empty')).to_be_visible()
    click('#home .launch')
    expect(find('#flasher-view')).to_be_visible()
    expect(find('#heading')).to_have_text('Connect your BW16')
    assert page.url.endswith('#bw16')
    page.reload()
    expect(find('#engine')).to_have_text('WASM ready')
    expect(find('#heading')).to_have_text('Connect your BW16')
    click('#esp32')
    find('#baud').select_option('460800')
    click('#connect')
    expect(find('#heading')).to_have_text('ESP32-C5')
    expect(find('#capacity')).to_have_text('4 MiB')
    assert page.evaluate('testRom.speed') == 460800
    find('#picker').set_input_files(file('merged.bin', b'X' * 4456448))
    expect(find('#file-error')).to_contain_text('capacity')
    expect(find('#flash')).to_be_disabled()
    click('#list button')
    find('#picker').set_input_files([file('bootloader.bin', b'B' * 777),
                                   file('partitions.bin', b'P' * 99),
                                   file('firmware.bin', bytes(range(256)) * 12)])
    offsets = find('.offset')
    assert offsets.evaluate_all('xs=>xs.map(x=>x.value)') == ['0x2000', '0x8000', '0x10000']
    offsets.nth(2).fill('0x8000')
    expect(find('#file-error')).to_contain_text('overlap')
    offsets.nth(2).fill('0x11000')
    for w in (320, 390, 768, 830, 1366):
        page.set_viewport_size(dict(width=w, height=900))
        assert page.evaluate('document.documentElement.scrollWidth') == w
    if os.environ.get('SCREENSHOT'):
        page.screenshot(path=os.environ['SCREENSHOT'], full_page=True)
    click('#erase')
    click('#confirm-box button[value="cancel"]')
    assert page.evaluate('!testRom.calls.includes(2)')
    click('#auto-reset')
    click('#flash')
    click('#approve')
    expect(find('#phase')).to_have_text('Flashed and verified')
    expect(find('#percent')).to_have_text('100%')
    assert page.evaluate('testRom.flash[0x11002]') == 2
    click('#verify')
    expect(find('#phase')).to_have_text('Verification passed')
    click('#erase')
    click('#approve')
    expect(find('#phase')).to_have_text('Erased and verified', timeout=20000)
    assert page.evaluate('testRom.flash.every(x=>x===255)')
    click('#auto-reset')
    click('#flash')
    click('#approve')
    expect(find('#connection')).to_have_text('Disconnected')
    expect(find('#phase')).to_have_text('Flashed and verified')
    assert page.evaluate('testRom.signals.length') >= 7
    click('#monitor')
    click('#listen')
    find('#message').fill('Hello from VALZ')
    click('#send')
    expect(find('#output')).to_contain_text('Hello from VALZ')
    click('#listen')
    expect(find('#connection')).to_have_text('Disconnected')
    click('#activity')
    page.evaluate('window.useBW = true')
    click('#bw16')
    expect(find('#heading')).to_have_text('Connect your BW16')
    expect(find('#count')).to_have_text('0')
    expect(find('#erase')).to_be_hidden()
    expect(find('#baud')).to_have_value('115200')
    click('#guide')
    expect(find('#bw-guide')).to_be_visible()
    click('#help-box button')
    click('#connect')
    expect(find('#heading')).to_contain_text('RTL8720DN')
    expect(find('#capacity')).to_have_text('2 MiB')
    expect(find('#esp32')).to_be_disabled()
    find('#picker').set_input_files(file('wrong.bin', b'ESP32' * 12))
    expect(find('#file-error')).to_contain_text('Expected a BW16')
    expect(find('#flash')).to_be_disabled()
    click('#list button')
    images = [('km0_boot_all.bin', 0), ('km4_boot_all.bin', 0x4000), ('renamed.bin', 0x6000)]
    find('#picker').set_input_files([
        file(name, bytes(page.evaluate('addr => [...bwImage(addr)]', addr))) for name, addr in images
    ])
    expect(find('#flash')).to_be_enabled()
    assert offsets.evaluate_all('xs=>xs.map(x=>x.value)') == ['0x0', '0x4000', '0x6000']
    assert offsets.evaluate_all('xs=>xs.every(x=>x.readOnly)')
    for w in (320, 390, 768, 830, 1366):
        page.set_viewport_size(dict(width=w, height=900))
        assert page.evaluate('document.documentElement.scrollWidth') == w
    click('#auto-reset')
    click('#flash')
    expect(find('#summary')).to_contain_text('0x6000')
    click('#confirm-box button[value="cancel"]')
    assert page.evaluate('bwTest.erased.length') == 0
    click('#flash')
    click('#approve')
    expect(find('#phase')).to_have_text('Flashed and verified')
    assert page.evaluate('bwTest.flash[0x2000]') == 0x79
    click('#verify')
    expect(find('#phase')).to_have_text('Verification passed')
    click('#reset')
    expect(find('#connection')).to_have_text('Disconnected')
    click('#esp32')
    expect(find('#baud')).to_have_value('460800')
    expect(offsets.nth(2)).to_have_value('0x11000')
    expect(find('#erase')).to_be_visible()
    assert 'Port close:' not in find('#log').inner_text()
    assert not errors, errors
    browser.close()
    server.shutdown()
    server.server_close()
print('Chromium UI + virtual Web Serial passed')
