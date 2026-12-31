// Independent Web Serial peer. The ROM accepts RAM frames. Only the running
// SRAM loader handles flash traffic. Coalesce prompts and fragment payloads.
const check = (ok, msg) => { if (!ok) throw Error('Mock UART: ' + msg); };
const sum = p => p.reduce((a, b) => a + b, 0) % 256;

export class Ameba {
  constructor(code = 0x16) {
    this.id = [0xef, 0x40, code];
    this.flash = new Uint8Array(2 ** code).fill(0x79);
    this.ram = new Uint8Array(5120);
    this.events = [];
    this.erased = [];
    this.chunks = [];
    this.baud = this.speed = 115200;
    this.reply(82, 79, 77, 13, 10, 21, 21);
  }
  now() { return performance.now(); }
  progress(...event) { this.events.push(event); }
  reply(...bytes) {
    const data = Uint8Array.from(bytes);
    this.chunks.push(data.slice(0, 1));
    if (bytes.length > 1) this.chunks.push(data.slice(1, 37));
    if (bytes.length > 37) this.chunks.push(data.slice(37));
  }
  async read() { return this.chunks.shift() ?? null; }
  async changeBaud(speed) {
    check(speed === this.speed, 'wrong port baud');
    this.baud = speed;
    this.chunks.length = 0;
    this.reply(21, 21);
  }
  readFrame() {
    const { seq, pos, end } = this.out;
    check(pos + 1024 <= end && end <= this.flash.length, 'read range');
    const data = this.flash.subarray(pos, pos + 1024);
    this.reply(2, seq, 255-seq, ...data, sum(data) ^ (this.corrupt ? 1 : 0));
    this.out.seq = (seq + 1) % 256;
    this.out.pos += 1024;
  }
  async write(p) {
    check(this.baud === this.speed, 'UART out of sync');
    const op = p[0];
    const view = new DataView(p.buffer, p.byteOffset, p.length);
    if (this.out) {
      if (op === 6) return this.readFrame();
      check(op === 24, 'read cancellation');
      this.out = null;
      return this.reply(6, 21);
    }
    if (this.incoming) {
      if (op === 4) {
        this.incoming = false;
        this.loaded = true;
        this.speed = 115200;
        return this.reply(6, 21, 21);
      }
      check(op === 2 && p.length === 1032, 'STX frame');
      check(p[1] === this.seq && p[2] === 255-this.seq, 'sequence');
      check(sum(p.slice(3, -1)) === p.at(-1), 'addressed checksum');
      const addr = view.getUint32(3, true);
      const data = p.slice(7, -1);
      if (this.loaded) {
        if (this.reject) return this.reply(21);
        const pos = addr - 0x08000000;
        check(pos % 1024 === 0 && pos >= 0 && pos < this.flash.length, 'write address');
        check(this.flash.slice(pos, pos+1024).every(b => b === 255), 'write before erase');
        this.flash.set(data, pos);
      } else {
        check(addr === 0x82000 + 1024 * (this.seq - 1), 'RAM address');
        this.ram.set(data, addr - 0x82000);
      }
      this.seq = (this.seq + 1) % 256;
      return this.reply(6);
    }
    if (op === 0x31) {
      const off = view.getUint32(1, true) - 0x82000;
      check(off >= 0 && off <= this.ram.length - 4, 'loader probe');
      return this.reply(49, ...this.ram.slice(off, off + 4), 21);
    }
    if (op === 7) {
      this.incoming = true;
      this.seq = 1;
      return this.reply(6);
    }
    check(this.loaded, 'missing loader');
    if (op === 5) {
      this.speed = {16:230400, 18:460800, 20:921600}[p[1]];
      return this.reply(6);
    }
    if (op === 0x21) {
      check(p[1] === 0x9f && p[2] === 3, 'RDID');
      return this.reply(33, ...this.id, 21);
    }
    check(p.length === 6 && [23,32].includes(op), 'invalid operation');
    const pos = p[1] + p[2]*256 + p[3]*65536;
    const n = view.getUint16(4, true);
    check(pos % 4096 === 0 && pos + n*4096 <= this.flash.length, 'sector bounds');
    if (op === 23) {
      check(n === 1, 'sector erase');
      this.erased.push(pos);
      this.flash.fill(255, pos, pos + 4096);
      return this.reply(6, 21);
    }
    this.out = {pos, end:pos + n*4096, seq:1};
    this.readFrame();
  }
}

// Synthetic SDK-style XIP + RAM sections, no firmware code.
export function image(addr, length = 4500) {
  const data = Uint8Array.from({length}, (_, i) => i % 251);
  const boot = addr !== 0x6000;
  const magic = boot ? [153,153,150,150,63,204,102,252] : [56,49,57,53,56,55,49,49];
  function section(pos, size, load) {
    data.set(magic, pos);
    const view = new DataView(data.buffer);
    view.setUint32(pos+8, size, true);
    view.setUint32(pos+12, load, true);
    data.fill(0xff, pos+16, pos+32);
  }
  section(0, 0, boot ? 0x08000020 + addr : 0x0c000020);
  section(32, boot ? length-64 : 384, addr === 0x4000 ? 0x1007d000 : 0x82000);
  if (!boot) {
    section(4096, length-4224, 0x0e000020);
    section(length-96, 64, 0x10000000);
  }
  return data;
}
