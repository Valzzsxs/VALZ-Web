import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifiedFile } from '../dist/library.js';

test('Public catalog includes only BINs, tracks replacements and removes stale files', t => {
  const root = mkdtempSync(join(tmpdir(), 'valz-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const source = join(root, 'firmware');
  const output = join(root, 'dist/firmware');
  const build = join(root, 'scripts/catalog.py');
  for (const dir of ['scripts','firmware/ESP32/Board v1', 'firmware/BW16', 'firmware/.git'])
    mkdirSync(join(root, dir), { recursive:true });
  copyFileSync(new URL('../scripts/catalog.py', import.meta.url), build);
  function run() {
    execFileSync('python3', [build]);
    return JSON.parse(readFileSync(join(output, 'index.json')));
  }
  assert.deepEqual(run(), []);
  const filename = '0x10000-BIN <demo> #2.BIN';
  const app = join(source, 'ESP32/Board v1', filename);
  writeFileSync(app, 'version one');
  const note = app.slice(0,-4) + '.txt';
  writeFileSync(note, 'Layar OLED\nVersi 1');
  symlinkSync(build, join(source, 'BW16/renamed.txt'));
  writeFileSync(join(source,'BW16/renamed.bin'), 'test');
  writeFileSync(join(source,'extra.bin'), Uint8Array.of(0xe9));
  writeFileSync(join(source,'unknown.bin'), 'unassigned');
  writeFileSync(join(source,'ESP32/notes.md'), 'not published');
  writeFileSync(join(source,'BW16/zero.bin'), '');
  writeFileSync(join(source,'BW16/pointer.bin'), 'version https://git-lfs.github.com/spec/v1');
  writeFileSync(join(source,'.git/hidden.bin'), 'hidden');
  symlinkSync(build, join(source, 'link.bin'));
  const items = run();
  assert.equal(items.length, 4);
  const entry = items.find(x => x.name === filename);
  assert.equal(entry.description, 'Layar OLED\nVersi 1');
  assert.equal(items.find(x => x.name === 'renamed.bin').description, '');
  rmSync(note);
  assert.equal(run().find(x => x.name === filename).description, '');
  assert.equal(entry.board, 'esp32');
  assert.equal(entry.offset, 65536);
  assert.equal(entry.group, 'Board v1');
  assert.equal(items.find(x => x.name === 'renamed.bin').board, 'bw16');
  assert.equal(items.find(x => x.name === 'unknown.bin').board, 'other');
  assert.equal(items.find(x => x.name === 'extra.bin').board, 'esp32');
  assert.equal(entry.sha256, createHash('sha256').update('version one').digest('hex'));
  assert.equal(readFileSync(join(output,entry.sha256 + '.bin'),'utf8'), 'version one');
  writeFileSync(app, 'version two');
  rmSync(join(source,'BW16/renamed.bin'));
  const updated = run();
  assert.equal(updated.length, 3);
  assert.notEqual(updated.find(x => x.name === filename).sha256, entry.sha256);
  assert.ok(!readdirSync(output).includes(entry.sha256 + '.bin'));
  assert.equal(readdirSync(output).length, 4);
});

test('Library rejects invalid size, bad checksum and unexpected paths before queuing', async t => {
  const item = {name:'demo.bin', board:'esp32', group:'', size:4,
    sha256:createHash('sha256').update('test').digest('hex')};
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, './firmware/' + item.sha256 + '.bin');
    return new Response('test');
  });
  const file = await verifiedFile(item);
  assert.equal(await file.text(), 'test');
  assert.equal(file.name, item.name);
  await assert.rejects(verifiedFile({...item, size:5}), /size mismatch/);
  await assert.rejects(verifiedFile({...item, sha256:'../vendor'}), /Invalid firmware/);
  globalThis.fetch.mock.mockImplementation(async () => new Response('tEst'));
  await assert.rejects(verifiedFile(item), /SHA-256/);
  globalThis.fetch.mock.mockImplementation(async () => new Response(null, {status:404}));
  await assert.rejects(verifiedFile(item), /unavailable/);
});
