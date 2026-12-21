// Test-only, independent model of the ROM wire format. Never shipped in dist/.
export const targets = [
  ['ESP32', 0, 0x3ff42000, 0x1000],
  ['ESP32-S2', 2, 0x3f402000, 0x1000],
  ['ESP32-S3', 9, 0x60002000, 0],
  ['ESP32-C3', 5, 0x60002000, 0],
  ['ESP32-C5', 23, 0x60003000, 0x2000],
  ['ESP32-C6', 13, 0x60003000, 0],
  ['ESP32-H2', 16, 0x60003000, 0],
];

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function decode(packet) {
  expect(packet[0] === 192 && packet.at(-1) === 192, 'No frame');
  const data = [];
  for (let i = 1; i < packet.length - 1; ++i) {
    const b = packet[i];
    if (b === 219) {
      const escaped = packet[++i];
      expect(escaped === 220 || escaped === 221, 'Bad escape');
      data.push(escaped === 220 ? 192 : 219);
    } else {
      expect(b !== 192, 'Unescaped data');
      data.push(b);
    }
  }
  return new Uint8Array(data);
}

function encode(op, value, data, status) {
  const bytes = new Uint8Array(12 + data.length);
  bytes.set([1, op, data.length + 4, 0]);
  new DataView(bytes.buffer).setUint32(4, value, true);
  bytes.set(data, 8);
  if (status) bytes.set([1, status], 8 + data.length);
  const result = [192];
  for (const b of bytes) {
    if (b === 192 || b === 219) result.push(219, b === 192 ? 220 : 221);
    else result.push(b);
  }
  return new Uint8Array([...result, 192]);
}

export class Rom {
  constructor(target, md5) {
    [this.name, this.id, this.base] = target;
    this.digest = md5;
    this.jedec = 0x1640ef;
    this.flash = new Uint8Array(4194304).fill(0x78);
    this.regs = new Map([[0x40001000, this.id === 0 ? 0xf01d83 : 0x7c6]]);
    this.chunks = [];
    this.events = [];
    this.calls = [];
    this.speed = 115200;
  }
  now() { return performance.now(); }
  progress(...args) { this.events.push(args); }
  async changeBaud(b) { this.speed = b; }
  async read() { return this.chunks.shift() ?? null; }
  async write(packet) {
    const bytes = decode(packet);
    const dv = new DataView(bytes.buffer);
    const op = bytes[1], data = bytes.subarray(8);
    const arg = i => dv.getUint32(8 + 4 * i, true);
    expect(!bytes[0] && dv.getUint16(2, true) === data.length, 'Bad command header');
    this.calls.push(op);
    let val = 0, result = [], error = 0;
    switch (op) {
      case 8:
        expect(data.length === 36 && arg(0) === 0x20120707 && data.slice(4).every(x => x === 85), 'Invalid sync');
        val = 0x20120707;
        this.chunks.push(Uint8Array.of(102, 101, 10));
        break;
      case 20:
        if (this.id === 0) { error = 5; break; }
        result = new Uint8Array(this.id === 2 ? 12 : 20);
        if (this.id !== 2) result[12] = this.id;
        result[0] = this.protection || 0;
        break;
      case 10: val = this.regs.get(arg(0)) || 0; break;
      case 9: {
        const addr = arg(0), value = arg(1);
        this.regs.set(addr, value);
        if (addr === this.base && value === 0x40000) {
          const usr = this.base + (this.id ? 0x18 : 0x1c);
          expect(this.regs.get(usr) === 0x90000000 && this.regs.get(usr + 8) === 0x7000009f &&
            this.regs.get(usr + 16) === 23, 'Incorrect SPI RDID setup');
          this.regs.set(addr, 0);
          this.regs.set(this.base + (this.id ? 0x58 : 0x80), this.jedec);
        }
        break;
      }
      case 13: expect(data.length === 8 && !arg(0) && !arg(1), 'Bad SPI attach'); break;
      case 11:
        expect(arg(1) === this.flash.length && arg(2) === 65536 && arg(3) === 4096 &&
          arg(4) === 256 && arg(5) === 65535, 'Bad SPI params');
        break;
      case 15: this.requested = arg(0); expect(!arg(1), 'Unexpected old baud'); break;
      case 2:
        expect(data.length === (this.id ? 20 : 16) && (!this.id || !arg(4)), 'Bad begin payload');
        expect(arg(2) === 1024 && arg(1) === Math.ceil(arg(0) / 1024), 'Bad blocks');
        this.start = arg(3);
        this.seq = 0;
        this.flash.fill(255, this.start, this.start + Math.ceil(arg(0) / 4096) * 4096);
        break;
      case 3: {
        const block = data.slice(16);
        expect(block.length === 1024 && arg(0) === 1024 && arg(1) === this.seq && !arg(2) && !arg(3), 'Bad block');
        expect(dv.getUint32(4, true) === block.reduce((a, b) => a ^ b, 0xef), 'Bad checksum');
        if (this.rejectWrite) { error = 8; break; }
        this.flash.set(block, this.start + this.seq++ * 1024);
        break;
      }
      case 19:
        expect(!arg(2) && !arg(3) && arg(1) % 4 === 0, 'Bad MD5 request');
        result = new TextEncoder().encode(await this.digest(this.flash.slice(arg(0), arg(0) + arg(1))));
        break;
      default: throw new Error('Unsupported opcode ' + op);
    }
    const response = encode(op, val, result, error);
    this.chunks.push(response.slice(0, 5), response.slice(5));
    if (op === 8) this.chunks.push(...Array(7).fill(response));
  }
}
