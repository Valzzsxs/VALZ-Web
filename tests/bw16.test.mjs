import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import init, { Bw16, bw16_offset } from '../dist/flasher.js';
import { Ameba, image } from './ameba.mjs';

await init({ module_or_path: await readFile(new URL('../dist/flasher_bg.wasm', import.meta.url)) });
const stub = await readFile(new URL('../vendor/imgtool_flashloader_amebad.bin', import.meta.url));
const hash = '9307121385cb390dfd2da64da2c6c515f17b5a9556b3d04021487c9b9f220b55';

test('BW16 loads the pinned helper and verifies three images across XMODEM wrap', async () => {
  assert.equal(createHash('sha256').update(stub).digest('hex'), hash);
  const uart = new Ameba(0x15);
  const loader = new Bw16(uart);
  assert.match(await loader.connect(460800), /BW16/);
  assert.equal(loader.jedec(), 0x1540ef);
  assert.equal(loader.size(), 2 << 20);
  assert.deepEqual(uart.ram.slice(0, stub.length), Uint8Array.from(stub));
  assert.ok(uart.ram.slice(stub.length).every(b => b === 255));
  const parts = [[0, 4500], [0x4000, 4456], [0x6000, 258*1024 + 9]];
  for (const [addr, length] of parts) {
    const data = image(addr, length);
    assert.equal(bw16_offset(data.slice(0, 32)), addr);
    loader.add(addr, data);
  }
  await loader.flash(true);
  assert.equal(uart.speed, 460800);
  assert.equal(uart.out, null);
  assert.deepEqual(uart.erased.slice(0,5), [0, 4096, 16384, 20480, 24576]);
  assert.ok(uart.flash.slice(0x2000, 0x4000).every(b => b === 0x79));
  for (const [addr, length] of parts) {
    assert.deepEqual(uart.flash.slice(addr, addr+length), image(addr, length));
    assert.equal(uart.flash[addr+length], 255);
  }
  const total = parts.reduce((n, [, len]) => n + len, 0);
  assert.deepEqual(uart.events.at(-1), ['verify', total, total, 3]);
  const erases = uart.erased.length;
  await loader.verify();
  uart.flash[0x6001] ^= 1;
  await assert.rejects(loader.verify(), /verification failed/);
  assert.equal(uart.erased.length, erases);
  assert.equal(uart.out, null);
  loader.free();
});

test('BW16 accepts a merged image, validates every section, rejects wrong targets and overlaps', async () => {
  const uart = new Ameba();
  uart.ram.set(stub);
  uart.loaded = true;
  const loader = new Bw16(uart);
  await loader.connect(115200);
  assert.equal(loader.size(), 4 << 20);
  const full = new Uint8Array(0x6000 + 4500).fill(255);
  for (const addr of [0, 0x4000, 0x6000]) full.set(image(addr), addr);
  assert.throws(() => loader.add(0, full.slice(0,-1)), /Incomplete/);
  assert.throws(() => loader.add(0, image(0x4000)), /offset/);
  assert.throws(() => loader.add(0, stub), /Expected a BW16/);
  assert.throws(() => loader.add(0, Uint8Array.of(0xe9, 3)), /Expected a BW16/);
  assert.throws(() => loader.add(0x6000, image(0x6000, 4 << 20)), /capacity/);
  loader.add(0, full);
  assert.throws(() => loader.add(0x4000, image(0x4000)), /overlap/);
  assert.equal(uart.erased.length, 0);
  await loader.flash(false);
  assert.deepEqual(uart.flash.slice(0, full.length), full);
  uart.corrupt = true;
  await assert.rejects(loader.verify(), /verification failed/);
  loader.free();
});

test('BW16 aborts on missing UART prompt, wrong helper, bad JEDEC or replacement before erase', async () => {
  for (const cause of ['timeout', 'loader', 'capacity', 'replacement']) {
    const uart = new Ameba();
    const loader = new Bw16(uart);
    if (cause === 'timeout') uart.chunks = [];
    if (cause === 'loader') uart.ram.set(stub.slice(0,4));
    if (cause === 'capacity') uart.id[2] = 0xff;
    if (cause === 'replacement') {
      await loader.connect(115200);
      loader.add(0, image(0));
      uart.id[0] = 0xc8;
      await assert.rejects(loader.flash(false), /changed/);
    } else {
      await assert.rejects(loader.connect(115200), /timeout|mismatch|SPI flash/);
    }
    assert.equal(uart.erased.length, 0);
    loader.free();
  }
});

test('BW16 stops after bounded NAK retries and never proceeds to another image', async () => {
  const uart = new Ameba();
  const loader = new Bw16(uart);
  await loader.connect(115200);
  loader.add(0x6000, image(0x6000));
  loader.add(0, image(0));
  uart.reject = true;
  await assert.rejects(loader.flash(true), /rejected/);
  assert.deepEqual(uart.erased, [0x6000, 0x7000]);
  loader.free();
});

test('Losing the BW16 port stops the current write before advancing to the next file', async () => {
  const uart = new Ameba();
  const loader = new Bw16(uart);
  await loader.connect(115200);
  loader.add(0x6000, image(0x6000));
  loader.add(0, image(0));
  const receive = uart.read.bind(uart);
  uart.read = async () => {
    if (uart.incoming && uart.seq === 2) throw Error('Serial stream ended.');
    return receive();
  };
  await assert.rejects(loader.flash(true), /Serial stream ended/);
  assert.deepEqual(uart.erased, [0x6000, 0x7000]);
  assert.ok(uart.flash.slice(0, 8192).every(byte => byte === 0x79));
  loader.free();
});
