import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import init, { Flasher, validate } from '../dist/flasher.js';
import { SerialLink } from '../dist/serial.js';
import { Rom, targets } from './rom.mjs';

await init({ module_or_path: await readFile(new URL('../dist/flasher_bg.wasm', import.meta.url)) });
const md5 = b => createHash('md5').update(b).digest('hex');

for (const target of targets) {
  test(target[0] + ' • detect, change baud, flash multiple, verify, reset', async () => {
    const rom = new Rom(target, md5);
    const loader = new Flasher(rom);
    assert.equal(await loader.connect(460800, ![0, 2].includes(rom.id)), target[0]);
    assert.equal(loader.size(), rom.flash.length);
    assert.equal(loader.jedec(), rom.jedec);
    assert.equal(loader.boot_offset(), target[3]);
    assert.equal(rom.speed, 460800);
    assert.equal(rom.requested, 460800);
    const one = Uint8Array.from({ length: 3105 }, (_, i) => i % 256);
    const two = Uint8Array.of(192, 219, 125);
    loader.add(0x10000, one);
    loader.add(0x8000, two);
    await loader.flash(true);
    assert.deepEqual(rom.flash.slice(0x10000, 0x10000 + one.length), one);
    assert.deepEqual(rom.flash.slice(0x8000, 0x8003), two);
    assert.equal(rom.flash[0x8003], 255);
    assert.equal(rom.flash[0x9000], 0x78);
    assert.deepEqual(rom.events.at(-1), ['verify', 3108, 3108, 2]);
    await loader.verify();
    rom.flash[0x8001] ^= 1;
    await assert.rejects(loader.verify(), /MD5 mismatch/);
    await loader.prepare_reset();
    loader.free();
  });
}
test('Erase covers entire 4 MiB device, with MD5 checks', async () => {
  const rom = new Rom(targets[4], md5), loader = new Flasher(rom);
  await loader.connect(115200, false);
  await loader.erase();
  assert.ok(rom.flash.every(x => x === 255));
  assert.equal(rom.calls.filter(op => op === 19).length, 16);
  assert.equal(rom.events.at(-1)[1], rom.flash.length);
});
test('Oversize, overlapping and wrong-chip input rejected before erase', async () => {
  const rom = new Rom(targets[4], md5), loader = new Flasher(rom);
  await loader.connect(115200, false);
  assert.throws(() => validate([0], [4456448], loader.size()), /capacity/);
  assert.throws(() => loader.add(0x400000, new Uint8Array(1)), /capacity/);
  const image = new Uint8Array(24);
  image.set([0xe9, 2]);
  assert.throws(() => loader.add(0, image), /incompatible/);
  loader.add(0, new Uint8Array(4097));
  assert.throws(() => loader.add(4096, image), /overlap/);
  assert.ok(!rom.calls.includes(2));
});
test('Protection and invalid JEDEC stop before a destructive command', async () => {
  const rom = new Rom(targets[2], md5), loader = new Flasher(rom);
  rom.protection = 1;
  await assert.rejects(loader.connect(115200, false), /Protected/);
  rom.protection = 0;
  rom.jedec = 0xffffff;
  await assert.rejects(loader.connect(115200, false), /Unknown JEDEC/);
  assert.ok(!rom.calls.includes(2));
});
test('Unacknowledged block stops writing immediately', async () => {
  const rom = new Rom(targets[3], md5), loader = new Flasher(rom);
  await loader.connect(115200, false);
  loader.add(0, new Uint8Array(2048));
  rom.rejectWrite = true;
  await assert.rejects(loader.flash(true), /0x08/);
  assert.equal(rom.calls.filter(x => x === 3).length, 1);
  assert.ok(!rom.calls.includes(19));
});
test('Web Serial read timeout keeps one pending reader, releases both locks', async () => {
  let controller;
  const port = {
    getInfo: () => ({}), open() {}, close() {},
    readable: new ReadableStream({ start(c) { controller = c; } }),
    writable: new WritableStream()
  };
  const link = new SerialLink(port);
  await link.open();
  assert.equal(await link.read(5), null);
  controller.enqueue(Uint8Array.of(42));
  assert.deepEqual(await link.read(50), Uint8Array.of(42));
  await link.close();
  assert.equal(port.readable.locked || port.writable.locked, false);
});
test('C5 compensates for a 48 MHz crystal when ROM assumes 40 MHz', async () => {
  const rom = new Rom(targets[4], md5), loader = new Flasher(rom);
  rom.regs.set(0x60096110, 40 << 24);
  rom.regs.set(0x60000014, 417);
  await loader.connect(921600, false);
  assert.equal(rom.requested, 768000);
  assert.equal(rom.speed, 921600);
});
test('JEDEC replacement between connection and write aborts before FLASH_BEGIN', async () => {
  const rom = new Rom(targets[4], md5), loader = new Flasher(rom);
  await loader.connect(115200, false);
  loader.add(0, new Uint8Array(800));
  rom.jedec = 0x1640c8;
  await assert.rejects(loader.flash(true), /Device changed/);
  assert.ok(!rom.calls.includes(2));
});
