//! The Realtek ROM loads the bundled helper into SRAM. Flash traffic only
//! starts after the helper and the serial flash ID have been checked.
use super::{Result, Segment, Transport};
use crate::ameba::{self, checksum, frame, sectors, FLASH, LOADER, RAM};
use crate::protocol::{word, BLOCK, SECTOR};
use crate::target::{capacity, layout};
use js_sys::Uint8Array;
use std::collections::VecDeque;
use wasm_bindgen::prelude::*;

const ACK: u8 = 0x06;
const NAK: u8 = 0x15;
const CAN: u8 = 0x18;
const SYNC_ERROR: &str = "BW16 timeout. Hold BOOT, tap RESET and reconnect at 115200 baud.";

struct Uart {
    port: Transport,
    rx: VecDeque<u8>,
}

impl Uart {
    async fn send(&self, bytes: &[u8]) -> Result<()> {
        self.port.write(Uint8Array::from(bytes)).await?;
        Ok(())
    }

    async fn receive(&mut self, n: usize, deadline: f64) -> Result<Vec<u8>> {
        while self.rx.len() < n {
            let remaining = deadline - self.port.now();
            if remaining <= 0.0 {
                return Err(SYNC_ERROR.into());
            }
            let chunk = self.port.read(remaining.ceil() as u32).await?;
            if chunk.is_null() || chunk.is_undefined() {
                return Err(SYNC_ERROR.into());
            }
            self.rx.extend(Uint8Array::new(&chunk).to_vec());
        }
        Ok(self.rx.drain(..n).collect())
    }

    // Download mode emits NAK repeatedly while idle. Discard these only
    // between commands, never inside a frame or its acknowledgement.
    async fn expect(&mut self, marker: u8) -> Result<()> {
        let deadline = self.port.now() + 4000.0;
        loop {
            let byte = self.receive(1, deadline).await?[0];
            if byte == marker {
                return Ok(());
            }
            if byte != NAK {
                return Err(format!("BW16 unexpected response 0x{byte:02X}. Reconnect.").into());
            }
        }
    }

    async fn idle(&mut self) -> Result<()> {
        // Allow boot log text before the first download prompt.
        let deadline = self.port.now() + 8000.0;
        while self.receive(1, deadline).await?[0] != NAK {}
        Ok(())
    }

    async fn ram_word(&mut self, addr: u32) -> Result<u32> {
        let mut cmd = [0x31; 5];
        cmd[1..].copy_from_slice(&addr.to_le_bytes());
        self.send(&cmd).await?;
        self.expect(0x31).await?;
        let reply = self.receive(5, self.port.now() + 2000.0).await?;
        if reply[4] != NAK {
            return Err("Invalid AmebaD ROM reply.".into());
        }
        Ok(word(&reply))
    }

    async fn check_loader(&mut self) -> Result<()> {
        for i in [0, 32, 64] {
            if self.ram_word(RAM + i).await? != word(&LOADER[i as usize..]) {
                return Err("BW16 flashloader mismatch. Power cycle and reconnect.".into());
            }
        }
        Ok(())
    }

    async fn flash_id(&mut self) -> Result<u32> {
        // RXSTATUS with the SPI RDID instruction and three response bytes.
        self.send(&[0x21, 0x9f, 3]).await?;
        self.expect(0x21).await?;
        let data = self.receive(4, self.port.now() + 2000.0).await?;
        if data[3] != NAK || !matches!(data[2], 0x15 | 0x16) {
            return Err("Expected a BW16 with 2 or 4 MiB SPI flash.".into());
        }
        Ok(word(&data) & 0xffffff)
    }

    async fn identify(&mut self) -> Result<u32> {
        self.check_loader().await?;
        let id = self.flash_id().await?;
        if self.flash_id().await? != id {
            return Err("Unstable BW16 flash ID. Check USB power.".into());
        }
        let size = capacity(id)?;
        if size != (2 << 20) && size != (4 << 20) {
            return Err("Unsupported BW16 flash capacity.".into());
        }
        Ok(id)
    }

    async fn change_baud(&mut self, baud: u32) -> Result<()> {
        let code = match baud {
            115200 => return Ok(()),
            230400 => 0x10,
            460800 => 0x12,
            921600 => 0x14,
            _ => return Err("Unsupported BW16 baud rate.".into()),
        };
        self.send(&[0x05, code]).await?;
        self.expect(ACK).await?;
        self.rx.clear();
        self.port.changeBaud(baud).await?;
        self.idle().await
    }

    async fn start(&mut self) -> Result<()> {
        self.send(&[0x07]).await?;
        self.expect(ACK).await
    }

    async fn block(&mut self, packet: &[u8]) -> Result<()> {
        for _ in 0..3 {
            self.send(packet).await?;
            match self.receive(1, self.port.now() + 4000.0).await?[0] {
                ACK => return Ok(()),
                NAK => continue,
                _ => break,
            }
        }
        Err("BW16 rejected an XMODEM block. Reset and retry.".into())
    }

    async fn finish(&mut self, baud: u32) -> Result<()> {
        self.send(&[0x04]).await?;
        self.expect(ACK).await?;
        // Each XMODEM download ends back at the 115200 command prompt.
        if baud != 115200 {
            self.rx.clear();
            self.port.changeBaud(115200).await?;
        }
        self.idle().await?;
        self.change_baud(baud).await
    }

    async fn load(&mut self) -> Result<()> {
        self.idle().await?;
        if self.ram_word(RAM).await? != word(LOADER) {
            self.start().await?;
            for (i, chunk) in LOADER.chunks(BLOCK).enumerate() {
                let packet = frame(RAM + (i * BLOCK) as u32, (i + 1) as u8, chunk);
                self.block(&packet).await?;
            }
            self.finish(115200).await?;
        }
        self.check_loader().await
    }

    async fn erase_sectors(&mut self, file: &Segment, index: u32) -> Result<()> {
        for offset in (0..file.bytes.len()).step_by(SECTOR as usize) {
            let size = file.bytes.len() as u32;
            self.port.progress("prepare", offset as u32, size, index);
            let addr = file.addr + offset as u32;
            self.send(&sectors(0x17, addr, 1)).await?;
            self.expect(ACK).await?;
        }
        Ok(())
    }

    async fn compare(&mut self, file: &Segment, done: u32, total: u32, index: u32) -> Result<()> {
        let count = file.bytes.len().div_ceil(SECTOR as usize);
        self.send(&sectors(0x20, file.addr, count as u16)).await?;
        let mut chunks = file.bytes.chunks(BLOCK).enumerate().peekable();
        while let Some((i, bytes)) = chunks.next() {
            self.expect(2).await?;
            let data = self.receive(BLOCK + 3, self.port.now() + 3000.0).await?;
            let payload = &data[2..BLOCK + 2];
            let seq = (i + 1) as u8;
            let addr = file.addr + (i * BLOCK) as u32;
            let valid = data[0] == seq && data[1] == !seq && checksum(payload) == data[BLOCK + 2];
            if !valid || !payload.starts_with(bytes) {
                self.send(&[CAN]).await?;
                return Err(format!("BW16 verification failed at block 0x{addr:X}.").into());
            }
            // XMREADV2 is sector sized. CAN ends at the last relevant block
            // and the loader acknowledges it before returning to idle.
            if chunks.peek().is_none() {
                self.send(&[CAN]).await?;
                self.expect(ACK).await?;
            } else {
                self.send(&[ACK]).await?;
            }
            let read = (i * BLOCK + bytes.len()) as u32;
            self.port.progress("verify", done + read, total, index);
        }
        Ok(())
    }
}

#[wasm_bindgen]
pub fn bw16_offset(header: &[u8]) -> Result<u32> {
    Ok(ameba::offset(header)?)
}

#[wasm_bindgen]
pub struct Bw16 {
    uart: Uart,
    id: Option<u32>,
    baud: u32,
    files: Vec<Segment>,
}

impl Bw16 {
    fn plan(&self) -> Result<u32> {
        let offsets: Vec<_> = self.files.iter().map(|f| f.addr).collect();
        let sizes: Vec<_> = self.files.iter().map(|f| f.bytes.len() as u32).collect();
        Ok(layout(&offsets, &sizes, self.size()?)?)
    }

    async fn recheck(&mut self) -> Result<()> {
        if self.uart.identify().await? != self.jedec()? {
            return Err("BW16 device changed. Disconnect and reconnect.".into());
        }
        Ok(())
    }
}

#[wasm_bindgen]
impl Bw16 {
    #[wasm_bindgen(constructor)]
    pub fn new(port: Transport) -> Self {
        Self {
            uart: Uart {
                port,
                rx: VecDeque::new(),
            },
            id: None,
            baud: 115200,
            files: Vec::new(),
        }
    }

    pub async fn connect(&mut self, baud: u32) -> Result<String> {
        self.id = None;
        self.clear();
        self.uart.load().await?;
        self.uart.change_baud(baud).await?;
        self.id = Some(self.uart.identify().await?);
        self.baud = baud;
        Ok("BW16 · RTL8720DN".into())
    }

    pub fn jedec(&self) -> Result<u32> {
        self.id.ok_or_else(|| "Connect a BW16 first.".into())
    }

    pub fn size(&self) -> Result<u32> {
        Ok(capacity(self.jedec()?)?)
    }

    pub fn clear(&mut self) {
        self.files.clear();
    }

    pub fn add(&mut self, addr: u32, bytes: Vec<u8>) -> Result<()> {
        ameba::check(addr, &bytes)?;
        self.files.push(Segment { addr, bytes });
        if let Err(e) = self.plan() {
            self.files.pop();
            return Err(e);
        }
        Ok(())
    }

    pub async fn flash(&mut self, verify: bool) -> Result<()> {
        let total = self.plan()?;
        self.recheck().await?;
        let mut done = 0;
        for i in 0..self.files.len() {
            let file = &self.files[i];
            let index = i as u32 + 1;
            self.uart.erase_sectors(file, index).await?;
            self.uart.start().await?;
            self.uart.port.progress("write", done, total, index);
            for (j, chunk) in file.bytes.chunks(BLOCK).enumerate() {
                let addr = FLASH + file.addr + (j * BLOCK) as u32;
                let packet = frame(addr, (j + 1) as u8, chunk);
                self.uart.block(&packet).await?;
                done += chunk.len() as u32;
                self.uart.port.progress("write", done, total, index);
            }
            self.uart.finish(self.baud).await?;
            self.recheck().await?;
        }
        if verify {
            self.verify().await?;
        }
        Ok(())
    }

    pub async fn verify(&mut self) -> Result<()> {
        let total = self.plan()?;
        self.recheck().await?;
        let mut done = 0;
        for (i, file) in self.files.iter().enumerate() {
            self.uart.compare(file, done, total, i as u32 + 1).await?;
            done += file.bytes.len() as u32;
        }
        Ok(())
    }
}
