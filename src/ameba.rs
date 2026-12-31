//! Standard BW16 (RTL8720DN) images and AmebaD's addressed XMODEM variant.
use crate::protocol::{word, BLOCK, SECTOR};

pub const RAM: u32 = 0x0008_2000;
pub const FLASH: u32 = 0x0800_0000;
pub const LOADER: &[u8] = include_bytes!("../vendor/imgtool_flashloader_amebad.bin");
const BOOT: &[u8] = &[0x99, 0x99, 0x96, 0x96, 0x3f, 0xcc, 0x66, 0xfc];
const IMAGE2: &[u8] = b"81958711";
const HEADER: usize = 32;

pub fn offset(data: &[u8]) -> Result<u32, String> {
    if data.len() >= HEADER {
        let load = word(&data[12..]);
        if data.starts_with(BOOT) {
            match load {
                0x0800_0020 => return Ok(0),
                0x0800_4020 => return Ok(0x4000),
                _ => {}
            }
        }
        if data.starts_with(IMAGE2) && load == 0x0c00_0020 {
            return Ok(0x6000);
        }
    }
    Err("Expected a BW16 boot, combined Image2 or merged BIN. See Guide.".into())
}

fn section(data: &[u8], magic: &[u8]) -> Result<usize, String> {
    if data.len() >= HEADER && data.starts_with(magic) {
        let size = word(&data[8..]) as usize;
        if size <= data.len() - HEADER {
            return Ok(HEADER + size);
        }
    }
    Err("Incomplete BW16 image. Check the file and build target.".into())
}

fn boot(data: &[u8]) -> Result<(), String> {
    if data.len() > 0x2000 {
        return Err("BW16 boot image exceeds its 8 KiB region.".into());
    }
    let xip = section(data, BOOT)?;
    section(&data[xip..], BOOT)?;
    Ok(())
}

fn application(data: &[u8]) -> Result<(), String> {
    let xip = section(data, IMAGE2)?;
    let ram = section(&data[xip..], IMAGE2)?;
    // The SDK pads the KM0 image to a sector boundary before appending KM4.
    let km4 = (xip + ram).next_multiple_of(SECTOR as usize);
    let hp = data.get(km4..).ok_or("Missing BW16 KM4 image.")?;
    let code = section(hp, IMAGE2)?;
    section(&hp[code..], IMAGE2)?;
    Ok(())
}

pub fn check(addr: u32, data: &[u8]) -> Result<(), String> {
    let expected = offset(data)?;
    if addr != expected {
        return Err(format!("This BW16 image requires offset 0x{expected:X}."));
    }
    match addr {
        0 if data.len() > 0x2000 => {
            if data.len() <= 0x6000 {
                return Err("Incomplete merged BW16 image.".into());
            }
            boot(&data[..0x2000])?;
            check(0x4000, &data[0x4000..0x6000])?;
            check(0x6000, &data[0x6000..])
        }
        0 | 0x4000 => boot(data),
        _ => application(data),
    }
}

pub fn checksum(bytes: &[u8]) -> u8 {
    bytes.iter().copied().fold(0, u8::wrapping_add)
}

// Always use STX. The loader programs a full KiB even on the final block.
pub fn frame(addr: u32, seq: u8, bytes: &[u8]) -> Vec<u8> {
    let mut out = vec![0xff; BLOCK + 8];
    out[..3].copy_from_slice(&[2, seq, !seq]);
    out[3..7].copy_from_slice(&addr.to_le_bytes());
    out[7..7 + bytes.len()].copy_from_slice(bytes);
    out[BLOCK + 7] = checksum(&out[3..BLOCK + 7]);
    out
}

pub fn sectors(cmd: u8, addr: u32, count: u16) -> [u8; 6] {
    let [lo, mid, hi, _] = addr.to_le_bytes();
    let [a, b] = count.to_le_bytes();
    [cmd, lo, mid, hi, a, b]
}
