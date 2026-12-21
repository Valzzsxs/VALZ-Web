//! ESP ROM protocol. Only raw byte streams cross the browser boundary.
pub const FLASH_BEGIN: u8 = 0x02;
pub const FLASH_DATA: u8 = 0x03;
pub const SYNC: u8 = 0x08;
pub const WRITE_REG: u8 = 0x09;
pub const READ_REG: u8 = 0x0a;
pub const SPI_SET_PARAMS: u8 = 0x0b;
pub const SPI_ATTACH: u8 = 0x0d;
pub const CHANGE_BAUD: u8 = 0x0f;
pub const FLASH_MD5: u8 = 0x13;
pub const SECURITY_INFO: u8 = 0x14;
pub const BLOCK: usize = 1024;
pub const SECTOR: u32 = 4096;

pub fn words(args: &[u32]) -> Vec<u8> {
    args.iter().flat_map(|n| n.to_le_bytes()).collect()
}
pub fn word(buf: &[u8]) -> u32 {
    u32::from_le_bytes(buf[..4].try_into().unwrap())
}
pub fn sync_payload() -> Vec<u8> {
    let mut data = vec![0x55; 36];
    data[..4].copy_from_slice(&[7, 7, 0x12, 0x20]);
    data
}

pub fn begin_payload(legacy: bool, addr: u32, len: u32) -> Vec<u8> {
    let count = len.div_ceil(BLOCK as u32);
    let mut data = words(&[len, count, BLOCK as u32, addr]);
    if !legacy {
        data.extend(0u32.to_le_bytes()); // Plaintext, never request encrypted writes.
    }
    data
}

pub fn block_payload(index: u32, chunk: &[u8]) -> Vec<u8> {
    let mut data = words(&[BLOCK as u32, index, 0, 0]);
    data.extend_from_slice(chunk);
    data.resize(16 + BLOCK, 0xff);
    data
}

pub fn request(op: u8, data: &[u8]) -> Vec<u8> {
    let checksum = if op == FLASH_DATA {
        data[16..].iter().fold(0xef, |a, &b| a ^ b)
    } else {
        0
    };
    let [lo, hi] = (data.len() as u16).to_le_bytes();
    let header = [0, op, lo, hi, checksum, 0, 0, 0];
    let mut out = Vec::with_capacity(data.len() + 24);
    out.push(0xc0);
    for &b in header.iter().chain(data) {
        match b {
            0xc0 => out.extend([0xdb, 0xdc]),
            0xdb => out.extend([0xdb, 0xdd]),
            _ => out.push(b),
        }
    }
    out.push(0xc0);
    out
}

#[derive(Default)]
pub struct Decoder {
    frame: Vec<u8>,
    started: bool,
    esc: bool,
}

pub struct Response {
    pub value: u32,
    pub data: Vec<u8>,
}

impl Decoder {
    /// Retain partial escape sequences across arbitrary Web Serial chunks.
    /// Ignore console text, incomplete noise and extra SYNC replies.
    pub fn feed(&mut self, chunk: &[u8], op: u8) -> Result<Option<Response>, String> {
        for &b in chunk {
            if b == 0xc0 {
                self.started = true;
                let frame = std::mem::take(&mut self.frame);
                let escaped = std::mem::take(&mut self.esc);
                if escaped || frame.len() < 8 || frame[0] != 1 || frame[1] != op {
                    continue;
                }
                let size = u16::from_le_bytes([frame[2], frame[3]]) as usize;
                if size != frame.len() - 8 || size < 2 {
                    return Err(format!("Malformed ROM reply for 0x{op:02X}"));
                }
                // ROM responses normally have 4 status bytes (2 reserved).
                // Some ROMs return only the first two. Never interpret payload as status.
                let n = match (op, size) {
                    (SECURITY_INFO, 22 | 24) => 20,
                    (SECURITY_INFO, 14 | 16) => 12,
                    (FLASH_MD5, 34 | 36) => 32,
                    (_, 2 | 4) => 0,
                    _ => return Err(format!("Unexpected response length {size} for 0x{op:02X}")),
                };
                if frame[8 + n] != 0 || frame[9 + n] != 0 {
                    return Err(format!(
                        "ROM rejected 0x{op:02X} (error 0x{:02X})",
                        frame[9 + n]
                    ));
                }
                if n == 0 && matches!(op, FLASH_MD5 | SECURITY_INFO) {
                    return Err(format!("Missing payload for 0x{op:02X}"));
                }
                return Ok(Some(Response {
                    value: word(&frame[4..8]),
                    data: frame[8..8 + n].to_vec(),
                }));
            }
            if !self.started {
                continue;
            }
            if self.frame.len() > 512 {
                self.started = false;
                self.frame.clear();
                self.esc = false;
                continue;
            }
            if self.esc {
                self.esc = false;
                match b {
                    0xdc => self.frame.push(0xc0),
                    0xdd => self.frame.push(0xdb),
                    _ => {
                        self.started = false;
                        self.frame.clear();
                    }
                }
            } else if b == 0xdb {
                self.esc = true;
            } else {
                self.frame.push(b);
            }
        }
        Ok(None)
    }
}

pub fn check_md5(data: &[u8], response: &[u8], address: u32) -> Result<(), String> {
    let expected = format!("{:x}", md5::compute(data));
    if !response.eq_ignore_ascii_case(expected.as_bytes()) {
        return Err(format!(
            "MD5 mismatch at 0x{address:X}. Verification failed."
        ));
    }
    Ok(())
}
