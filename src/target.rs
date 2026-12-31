use crate::protocol::{word, SECTOR};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Chip {
    Esp32,
    S2,
    S3,
    C3,
    C5,
    C6,
    H2,
}

impl Chip {
    pub fn name(self) -> &'static str {
        match self {
            Self::Esp32 => "ESP32",
            Self::S2 => "ESP32-S2",
            Self::S3 => "ESP32-S3",
            Self::C3 => "ESP32-C3",
            Self::C5 => "ESP32-C5",
            Self::C6 => "ESP32-C6",
            Self::H2 => "ESP32-H2",
        }
    }
    pub fn id(self) -> u32 {
        match self {
            Self::Esp32 => 0,
            Self::S2 => 2,
            Self::S3 => 9,
            Self::C3 => 5,
            Self::C5 => 23,
            Self::C6 => 13,
            Self::H2 => 16,
        }
    }
    pub fn from_security(data: &[u8]) -> Result<Self, String> {
        if !matches!(data.len(), 12 | 20) {
            return Err("Malformed security information.".into());
        }
        check_protection(word(data) & 5 != 0, data[4])?;
        if data.len() == 12 {
            return Ok(Self::S2);
        }
        let id = word(&data[12..]);
        [Self::C3, Self::S3, Self::C5, Self::C6, Self::H2, Self::S2]
            .into_iter()
            .find(|c| c.id() == id)
            .ok_or_else(|| format!("Unsupported ESP chip ID {id}."))
    }
    // SPI peripheral used for JEDEC RDID, not the SPI bus for external devices.
    pub fn spi(self) -> Spi {
        let base = match self {
            Self::Esp32 => 0x3ff42000,
            Self::S2 => 0x3f402000,
            Self::S3 | Self::C3 => 0x60002000,
            Self::C5 | Self::C6 | Self::H2 => 0x60003000,
        };
        let old = self == Self::Esp32;
        let usr = base + if old { 0x1c } else { 0x18 };
        Spi {
            cmd: base,
            usr,
            usr2: usr + 8,
            miso: usr + 16,
            w0: base + if old { 0x80 } else { 0x58 },
        }
    }
    pub fn boot_offset(self) -> u32 {
        match self {
            Self::Esp32 | Self::S2 => 0x1000,
            Self::C5 => 0x2000,
            _ => 0,
        }
    }
}

pub struct Spi {
    pub cmd: u32,
    pub usr: u32,
    pub usr2: u32,
    pub miso: u32,
    pub w0: u32,
}

pub fn check_protection(boot_or_download: bool, crypt: u8) -> Result<(), String> {
    if boot_or_download || crypt.count_ones() % 2 == 1 {
        return Err("Protected chip. Secure Boot, Secure Download or flash encryption detected. No writes allowed.".into());
    }
    Ok(())
}

pub fn capacity(jedec: u32) -> Result<u32, String> {
    let [vendor, kind, code, _] = jedec.to_le_bytes();
    let power = match (vendor, kind & 0x1f, code) {
        (0 | 0xff, _, _) => None,
        (0x1f, 4..=9, _) => Some((kind & 0x1f) + 15),
        (0x1f, _, _) => None,
        (_, _, 0x12..=0x1c) => Some(code),
        (_, _, 0x32..=0x3a) => Some(code - 0x20),
        (_, _, 0x20..=0x22) => Some(code - 6),
        _ => None,
    };
    power
        .map(|n| 1u32 << n)
        .ok_or_else(|| format!("Unknown JEDEC flash ID 0x{jedec:06X}. Check the connection."))
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub struct Device {
    pub chip: Chip,
    pub jedec: u32,
    pub size: u32,
}
pub const ROM_LIMIT: u32 = 16 * 1024 * 1024; // 24-bit address space; no bank switching
pub fn layout(offsets: &[u32], sizes: &[u32], limit: u32) -> Result<u32, String> {
    if offsets.is_empty() || offsets.len() != sizes.len() {
        return Err("Select at least one firmware file.".into());
    }
    let mut ranges = Vec::new();
    let mut total = 0u32;
    for (i, (&start, &size)) in offsets.iter().zip(sizes).enumerate() {
        let n = i + 1;
        if size == 0 {
            return Err(format!("File {n} is empty."));
        }
        if start % SECTOR != 0 {
            return Err(format!(
                "File {n} needs a 4 KiB aligned offset (multiple of 0x1000)."
            ));
        }
        let end = start
            .checked_add(size)
            .and_then(|v| v.checked_next_multiple_of(SECTOR))
            .ok_or_else(|| format!("File {n} overflows the address space."))?;
        if end > limit {
            return Err(format!(
                "File {n} exceeds flash capacity (0x{limit:X} bytes)."
            ));
        }
        if end > ROM_LIMIT {
            return Err(format!("File {n} exceeds the 16 MiB ROM address limit."));
        }
        for (j, &(a, b)) in ranges.iter().enumerate() {
            if a < end && start < b {
                return Err(format!(
                    "Files {} and {n} overlap. Check the offsets.",
                    j + 1
                ));
            }
        }
        ranges.push((start, end));
        total += size;
    }
    Ok(total)
}

pub fn check_image(chip: Chip, addr: u32, bytes: &[u8]) -> Result<(), String> {
    if crate::ameba::offset(bytes).is_ok() {
        return Err("BW16 firmware selected. Switch the board to BW16.".into());
    }
    // Only inspect plausible ESP image headers. Raw files (NVS, partitions, etc.)
    // and the contents of segments must remain byte-for-byte unchanged.
    let base = if addr == 0 && bytes.first() != Some(&0xe9) {
        chip.boot_offset() as usize
    } else {
        0
    };
    if let Some(header) = bytes.get(base..base + 24) {
        if header[0] == 0xe9 && (1..=16).contains(&header[1]) && header[2] <= 5 && header[23] <= 1 {
            let id = u16::from_le_bytes([header[12], header[13]]) as u32;
            if id != chip.id() {
                return Err(format!(
                    "Image at 0x{:X} targets chip ID {id}, incompatible with {}.",
                    addr + base as u32,
                    chip.name()
                ));
            }
        }
    }
    Ok(())
}
