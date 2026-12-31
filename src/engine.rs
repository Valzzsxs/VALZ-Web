mod bw16;

use crate::{protocol::*, target::*};
use js_sys::Uint8Array;
use wasm_bindgen::prelude::*;

type Result<T> = std::result::Result<T, JsValue>;

#[wasm_bindgen]
extern "C" {
    // Implemented by web/serial.js. The transport has no knowledge of ESP commands.
    pub type Transport;
    #[wasm_bindgen(method, catch)]
    async fn write(this: &Transport, data: Uint8Array) -> Result<JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn read(this: &Transport, timeout: u32) -> Result<JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn changeBaud(this: &Transport, baud: u32) -> Result<JsValue>;
    #[wasm_bindgen(method)]
    fn now(this: &Transport) -> f64;
    #[wasm_bindgen(method)]
    fn progress(this: &Transport, phase: &str, done: u32, total: u32, file: u32);
}

#[wasm_bindgen]
pub fn validate(offsets: &[u32], sizes: &[u32], limit: u32) -> Result<u32> {
    Ok(layout(offsets, sizes, limit)?)
}

struct Segment {
    addr: u32,
    bytes: Vec<u8>,
}

#[wasm_bindgen]
pub struct Flasher {
    port: Transport,
    device: Option<Device>,
    files: Vec<Segment>,
}

impl Flasher {
    async fn command(&self, op: u8, payload: &[u8], timeout: u32) -> Result<Response> {
        let wire = request(op, payload);
        self.port.write(Uint8Array::from(wire.as_slice())).await?;
        let deadline = self.port.now() + timeout as f64;
        let mut decoder = Decoder::default();
        loop {
            let remaining = deadline - self.port.now();
            if remaining <= 0.0 {
                return Err(format!("ROM timeout for command 0x{op:02X}.").into());
            }
            let chunk = self.port.read(remaining.ceil() as u32).await?;
            if chunk.is_null() || chunk.is_undefined() {
                return Err(format!(
                    "ROM timeout for command 0x{op:02X}. Check BOOT and baud rate."
                )
                .into());
            }
            if let Some(packet) = decoder.feed(&Uint8Array::new(&chunk).to_vec(), op)? {
                return Ok(packet);
            }
        }
    }
    async fn reg(&self, addr: u32) -> Result<u32> {
        Ok(self.command(READ_REG, &words(&[addr]), 2000).await?.value)
    }
    async fn set(&self, addr: u32, value: u32) -> Result<()> {
        self.command(WRITE_REG, &words(&[addr, value, u32::MAX, 0]), 2000)
            .await?;
        Ok(())
    }
    async fn sync(&self) -> Result<()> {
        for _ in 0..8 {
            if self.command(SYNC, &sync_payload(), 450).await.is_ok() {
                return Ok(());
            }
        }
        Err("No ROM response. Hold BOOT, tap RESET and reconnect at 115200 baud.".into())
    }
    async fn identify(&self) -> Result<Chip> {
        let info = self.command(SECURITY_INFO, &[], 1200).await;
        if let Ok(reply) = info {
            let chip = Chip::from_security(&reply.data)?;
            if chip == Chip::S2 && self.reg(0x40001000).await? != 0x7c6 {
                return Err("Invalid ESP32-S2 ROM signature.".into());
            }
            return Ok(chip);
        }
        // Only the original ESP32 lacks GET_SECURITY_INFO. Fail closed for
        // every other chip rather than continuing without its security flags.
        if self.reg(0x40001000).await? != 0x00f01d83 {
            return Err("Unsupported chip or security information unavailable.".into());
        }
        let cnt = (self.reg(0x3ff5a000).await? >> 20) & 0x7f;
        let boot = self.reg(0x3ff5a018).await? & 0x30;
        check_protection(boot != 0, cnt as u8)?;
        Ok(Chip::Esp32)
    }
    async fn prepare_usb(&self, chip: Chip) -> Result<()> {
        // USB Serial/JTAG does not service the RTC and super watchdogs.
        // These are temporary peripheral settings, cleared by a hardware reset.
        let (config, lock, sw, swlock, swkey, feed) = match chip {
            Chip::S3 => (
                0x60008098,
                0x600080b0,
                0x600080b4,
                0x600080b8,
                0x8f1d312a,
                1 << 31,
            ),
            Chip::C3 => (
                0x60008090,
                0x600080a8,
                0x600080ac,
                0x600080b0,
                0x8f1d312a,
                1 << 31,
            ),
            Chip::C6 | Chip::C5 => (
                0x600b1c00,
                0x600b1c18,
                0x600b1c1c,
                0x600b1c20,
                0x50d83aa1,
                1 << 18,
            ),
            Chip::H2 => (
                0x600b1c00,
                0x600b1c1c,
                0x600b1c20,
                0x600b1c24,
                0x50d83aa1,
                1 << 18,
            ),
            _ => return Ok(()),
        };
        self.set(lock, 0x50d83aa1).await?;
        self.set(config, 0).await?;
        self.set(lock, 0).await?;
        let val = self.reg(sw).await?;
        self.set(swlock, swkey).await?;
        self.set(sw, val | feed).await?;
        self.set(swlock, 0).await
    }
    async fn set_speed(&self, chip: Chip, baud: u32) -> Result<()> {
        if baud == 115200 {
            return Ok(());
        }
        if !matches!(baud, 230400 | 460800 | 921600) {
            return Err("Unsupported baud rate.".into());
        }
        let mut actual = baud;
        if chip == Chip::C5 {
            // C5 ROM may assume a different XTAL than the 40/48 MHz fitted.
            let expected = (self.reg(0x60096110).await? >> 24) & 0x7f;
            let div = self.reg(0x60000014).await? & 0xfffff;
            let crystal = match div {
                330..=365 => 40,
                398..=435 => 48,
                _ => 0,
            };
            if crystal != 0 && matches!(expected, 40 | 48) {
                actual = baud * expected / crystal;
            }
        } else if chip == Chip::Esp32 {
            let cal = (self.reg(0x3ff5f06c).await? >> 7) as u64;
            let osc = (self.reg(0x3ff5a010).await? & 0xff) as u64;
            let freq = cal * 15625 * osc / 40;
            if (24000000..=43000000).contains(&freq) {
                let nominal = if freq > 33000000 { 40000000 } else { 26000000 };
                actual = (u64::from(baud) * freq / nominal) as u32;
            }
        }
        self.command(CHANGE_BAUD, &words(&[actual, 0]), 2000)
            .await?;
        self.port.changeBaud(baud).await?;
        Ok(())
    }
    async fn rdid(&self, spi: &Spi) -> Result<u32> {
        self.set(spi.miso, 23).await?; // 24 MISO bits
        self.set(spi.usr, (1 << 31) | (1 << 28)).await?;
        self.set(spi.usr2, (7 << 28) | 0x9f).await?;
        self.set(spi.w0, 0).await?;
        self.set(spi.cmd, 1 << 18).await?;
        for _ in 0..12 {
            if self.reg(spi.cmd).await? & (1 << 18) == 0 {
                return Ok(self.reg(spi.w0).await? & 0xffffff);
            }
        }
        Err("SPI flash did not respond to JEDEC ID.".into())
    }
    async fn probe(&self, chip: Chip) -> Result<Device> {
        self.command(SPI_ATTACH, &words(&[0, 0]), 2500).await?;
        let spi = chip.spi();
        let saved = [
            self.reg(spi.usr).await?,
            self.reg(spi.usr2).await?,
            self.reg(spi.miso).await?,
        ];
        let read = async {
            let id = self.rdid(&spi).await?;
            if id != self.rdid(&spi).await? {
                return Err(JsValue::from("Unstable flash ID. Check USB power."));
            }
            Ok(id)
        }
        .await;
        for (addr, value) in [spi.usr, spi.usr2, spi.miso].into_iter().zip(saved) {
            self.set(addr, value).await?;
        }
        let jedec = read?;
        let size = capacity(jedec)?;
        self.command(
            SPI_SET_PARAMS,
            &words(&[0, size, 65536, SECTOR, 256, 0xffff]),
            2000,
        )
        .await?;
        Ok(Device { chip, jedec, size })
    }
    fn target(&self) -> Result<Device> {
        self.device
            .ok_or_else(|| "Connect an ESP32 in download mode first.".into())
    }
    async fn recheck(&self) -> Result<Device> {
        let current = self.target()?;
        let chip = self.identify().await?;
        if chip != current.chip || self.probe(chip).await? != current {
            return Err("Device changed. Disconnect and reconnect.".into());
        }
        Ok(current)
    }
    async fn begin(&self, d: Device, addr: u32, size: u32) -> Result<()> {
        let data = begin_payload(d.chip == Chip::Esp32, addr, size.next_multiple_of(4));
        let timeout = 10000 + size.div_ceil(1024 * 1024) * 40000;
        self.command(FLASH_BEGIN, &data, timeout).await?;
        Ok(())
    }
    async fn verify_region(&self, addr: u32, bytes: &[u8]) -> Result<()> {
        let mut padded = Vec::new();
        let data = if bytes.len() % 4 != 0 {
            padded.extend_from_slice(bytes);
            padded.resize(bytes.len().next_multiple_of(4), 0xff);
            padded.as_slice()
        } else {
            bytes
        };
        let len = data.len() as u32;
        let reply = self
            .command(
                FLASH_MD5,
                &words(&[addr, len, 0, 0]),
                5000 + len.div_ceil(1024 * 1024) * 10000,
            )
            .await?;
        Ok(check_md5(data, &reply.data, addr)?)
    }
    fn plan(&self, device: Device) -> Result<u32> {
        let addresses: Vec<_> = self.files.iter().map(|f| f.addr).collect();
        let sizes: Vec<_> = self.files.iter().map(|f| f.bytes.len() as u32).collect();
        let total = layout(&addresses, &sizes, device.size)?;
        for f in &self.files {
            check_image(device.chip, f.addr, &f.bytes)?;
        }
        Ok(total)
    }
}

#[wasm_bindgen]
impl Flasher {
    #[wasm_bindgen(constructor)]
    pub fn new(port: Transport) -> Self {
        Self {
            port,
            device: None,
            files: vec![],
        }
    }
    pub async fn connect(&mut self, baud: u32, usb_jtag: bool) -> Result<String> {
        self.device = None;
        self.sync().await?;
        let chip = self.identify().await?;
        if usb_jtag {
            self.prepare_usb(chip).await?;
        }
        self.set_speed(chip, baud).await?;
        self.device = Some(self.probe(chip).await?);
        Ok(chip.name().to_owned())
    }
    pub fn size(&self) -> Result<u32> {
        Ok(self.target()?.size)
    }
    pub fn jedec(&self) -> Result<u32> {
        Ok(self.target()?.jedec)
    }
    pub fn boot_offset(&self) -> Result<u32> {
        Ok(self.target()?.chip.boot_offset())
    }
    pub fn clear(&mut self) {
        self.files.clear();
    }
    pub fn add(&mut self, addr: u32, bytes: Vec<u8>) -> Result<()> {
        let target = self.target()?;
        self.files.push(Segment { addr, bytes });
        if let Err(e) = self.plan(target) {
            self.files.pop();
            return Err(e);
        }
        Ok(())
    }
    pub async fn flash(&self, verify: bool) -> Result<()> {
        let total = self.plan(self.target()?)?;
        let d = self.recheck().await?;
        let mut done = 0;
        for (i, file) in self.files.iter().enumerate() {
            let n = i as u32 + 1;
            self.port.progress("prepare", done, total, n);
            self.begin(d, file.addr, file.bytes.len() as u32).await?;
            self.port.progress("write", done, total, n);
            for (seq, chunk) in file.bytes.chunks(BLOCK).enumerate() {
                let data = block_payload(seq as u32, chunk);
                self.command(FLASH_DATA, &data, 5000).await?;
                done += chunk.len() as u32;
                self.port.progress("write", done, total, n);
            }
        }
        // FLASH_END exits the ROM. Keep the session for MD5 and subsequent
        // operations; the Web Serial transport pulses EN when reset is requested.
        if verify {
            self.verify_files(total).await?;
        }
        Ok(())
    }
    pub async fn verify(&self) -> Result<()> {
        let total = self.plan(self.target()?)?;
        self.recheck().await?;
        self.verify_files(total).await
    }
    pub async fn erase(&self) -> Result<()> {
        let d = self.recheck().await?;
        if d.size > ROM_LIMIT {
            return Err("Full erase unavailable beyond the 16 MiB ROM address limit.".into());
        }
        // ERASE_FLASH (0xd0) is stub-only. In ROM mode FLASH_BEGIN erases
        // the range synchronously. Check every erased region before continuing.
        const PART: u32 = 256 * 1024;
        let blank = vec![0xff; PART as usize];
        for start in (0..d.size).step_by(PART as usize) {
            let len = (d.size - start).min(PART);
            self.port.progress("erase", start, d.size, 0);
            self.begin(d, start, len).await?;
            self.verify_region(start, &blank[..len as usize]).await?;
        }
        self.port.progress("erase", d.size, d.size, 0);
        Ok(())
    }
    pub async fn prepare_reset(&self) -> Result<()> {
        if self.target()?.chip == Chip::S3 {
            // RTC_CNTL_OPTION1.FORCE_DOWNLOAD_BOOT may survive a USB reset.
            self.command(WRITE_REG, &words(&[0x6000812c, 0, 1, 0]), 1000)
                .await?;
        }
        Ok(())
    }
}

impl Flasher {
    async fn verify_files(&self, total: u32) -> Result<()> {
        let mut done = 0;
        for (i, file) in self.files.iter().enumerate() {
            self.port.progress("verify", done, total, i as u32 + 1);
            self.verify_region(file.addr, &file.bytes).await?;
            done += file.bytes.len() as u32;
        }
        self.port
            .progress("verify", done, total, self.files.len() as u32);
        Ok(())
    }
}
