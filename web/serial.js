// Web Serial owns the port, streams, settings and control lines. The ROM
// protocol, checksums, flash addresses and verification live in Rust.
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export class SerialLink {
  constructor(port, progress) {
    this.port = port;
    this.progress = progress;
    const { usbVendorId, usbProductId } = port.getInfo();
    this.jtag = usbVendorId === 0x303a && usbProductId === 0x1001;
    this.usb = usbVendorId === 0x303a;
  }

  now() { return performance.now(); }

  async open(baudRate = 115200) {
    await this.port.open({ baudRate, bufferSize: 65536, flowControl: 'none' });
    this.opened = true;
    this.reader = this.port.readable.getReader();
    this.writer = this.port.writable.getWriter();
    this.baud = baudRate;
  }

  async close() {
    if (!this.opened) return;
    this.opened = false;
    const { reader, writer } = this;
    this.reader = this.writer = this.pending = undefined;
    if (reader) {
      try { await reader.cancel(); } catch { /* disconnected */ }
      reader.releaseLock();
    }
    if (writer) {
      if (this.writeStalled) {
        try { await writer.abort(); } catch { /* disconnected */ }
      }
      writer.releaseLock();
    }
    await this.port.close();
  }

  async changeBaud(baud) {
    await wait(50);
    await this.close();
    await this.open(baud);
    await wait(60);
  }

  async write(data) {
    if (!this.writer) throw new Error('Serial port closed.');
    let timer;
    const stalled = new Promise((_, reject) => {
      timer = setTimeout(() => {
        this.writeStalled = true;
        reject(new Error('Serial write timed out. Reconnect the board.'));
      }, 6000);
    });
    try { await Promise.race([this.writer.write(data), stalled]); }
    finally { clearTimeout(timer); }
  }

  async read(timeout = 0) {
    if (!this.reader) throw new Error('Serial port closed.');
    // A timed-out read is still pending in Web Serial. Reuse it so a late
    // packet cannot be consumed by an orphaned reader after a sync retry.
    const pending = this.pending ??= this.reader.read();
    let timer;
    try {
      const result = timeout ? await Promise.race([
        pending, new Promise(resolve => { timer = setTimeout(resolve, timeout, null); })
      ]) : await pending;
      if (result === null) return null;
      if (this.pending === pending) this.pending = undefined;
      if (result.done) throw new Error('Serial stream ended.');
      return result.value;
    } finally { clearTimeout(timer); }
  }

  async signals(dtr, rts, delay = 0) {
    await this.port.setSignals({ dataTerminalReady: dtr, requestToSend: rts });
    if (delay) await wait(delay);
  }

  async boot() {
    if (this.jtag) {
      await this.signals(false, false, 100);
      await this.signals(true, false, 100);
      await this.signals(true, true);
      await this.signals(false, true, 100);
    } else {
      await this.signals(false, true, 100);
      await this.signals(true, false, 60);
    }
    await this.signals(false, false, 80);
  }

  async reset() {
    await this.signals(false, true, this.usb ? 200 : 100);
    await this.signals(false, false, this.usb ? 200 : 50);
  }
}
