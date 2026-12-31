use super::{protocol::*, target::*};

#[test]
fn sync_pattern() {
    let s = request(SYNC, &sync_payload());
    assert_eq!(&s[..13], &[0xc0, 0, 8, 36, 0, 0, 0, 0, 0, 7, 7, 0x12, 0x20]);
    assert_eq!(&s[13..45], &[0x55; 32]);
    assert_eq!(s[45], 0xc0);
}
#[test]
fn data_xor_excludes_header_and_includes_padding() {
    let payload = block_payload(7, &[0xc0, 0xdb, 0x53]);
    let req = request(FLASH_DATA, &payload);
    assert_eq!(req[5], 0xef ^ 0xc0 ^ 0xdb ^ 0x53 ^ 0xff);
    assert_eq!(&req[25..30], &[0xdb, 0xdc, 0xdb, 0xdd, 0x53]);
    assert_eq!(word(&payload[4..]), 7);
    assert_eq!(payload.len(), 16 + BLOCK);
}
#[test]
fn partial_slip_and_stale_sync() {
    let mut decoder = Decoder::default();
    let stale = [0xc0, 1, 8, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xc0];
    assert!(decoder.feed(&stale, READ_REG).unwrap().is_none());
    let buf = [
        0xc0, 1, 10, 4, 0, 0xdb, 0xdc, 0xdb, 0xdd, 1, 2, 0, 0, 0, 0, 0xc0,
    ];
    for b in &buf[..buf.len() - 1] {
        assert!(decoder.feed(&[*b], READ_REG).unwrap().is_none());
    }
    assert_eq!(
        decoder.feed(&[0xc0], READ_REG).unwrap().unwrap().value,
        0x0201dbc0
    );
}
#[test]
fn reject_short_or_failed_reply() {
    for (len, status) in [(2, 1), (4, 0)] {
        let buf = [0xc0, 1, 3, len, 0, 0, 0, 0, 0, status, 0, 0xc0];
        assert!(Decoder::default().feed(&buf, FLASH_DATA).is_err());
    }
}
#[test]
fn layout_allows_end_and_rejects_overflow() {
    assert_eq!(layout(&[0x3000, 0], &[4096, 8193], 16384), Ok(12289));
    for (a, s) in [
        (0, 0),
        (0, 16385),
        (1, 1),
        (0x4000, 1),
        (0xfffff000, 4096),
        (0, u32::MAX),
    ] {
        assert!(layout(&[a], &[s], 16384).is_err());
    }
    assert!(layout(&[ROM_LIMIT], &[1], ROM_LIMIT * 2).is_err());
}
#[test]
fn overlap_is_order_independent() {
    assert!(layout(&[4096, 0], &[1, 4097], 16384).is_err());
    assert!(layout(&[0, 0], &[1, 1], 16384).is_err());
}
#[test]
fn jedec_capacity() {
    assert_eq!(capacity(0x1640ef), Ok(4 << 20));
    assert_eq!(capacity(0x1840c8), Ok(16 << 20));
    assert_eq!(capacity(0x364085), Ok(4 << 20));
    assert_eq!(capacity(0x00471f), Ok(4 << 20));
    for id in [0, 0xffffff, 0x164000, 0x0440ef] {
        assert!(capacity(id).is_err());
    }
}
#[test]
fn chip_ids_and_legacy_format() {
    for chip in [Chip::C3, Chip::C5, Chip::C6, Chip::H2, Chip::S3] {
        let data = words(&[0, 0, 0, chip.id(), 0]);
        assert_eq!(Chip::from_security(&data), Ok(chip));
    }
    assert_eq!(Chip::from_security(&[0; 12]), Ok(Chip::S2));
    assert!(Chip::from_security(&[0; 20]).is_err());
    assert_eq!(begin_payload(true, 0, 1025), words(&[1025, 2, 1024, 0]));
    assert_eq!(
        begin_payload(false, 0x1000, 1024),
        words(&[1024, 1, 1024, 4096, 0])
    );
}
#[test]
fn protected_chips_blocked() {
    for (flags, bits) in [(1, 0), (4, 0), (0, 1), (0, 7)] {
        assert!(Chip::from_security(&words(&[flags, bits, 0, 23, 1])).is_err());
    }
    assert!(check_protection(false, 3).is_ok());
}
#[test]
fn mismatched_image_header() {
    let mut b = vec![0xff; 0x2000];
    b.extend_from_slice(&[0; 24]);
    b[0x2000..0x2002].copy_from_slice(&[0xe9, 1]);
    assert!(check_image(Chip::C5, 0, &b).is_err());
    b[0x200c] = 23;
    assert!(check_image(Chip::C5, 0, &b).is_ok());
}
#[test]
fn md5_checks_the_actual_response() {
    let digest = b"900150983CD24FB0D6963F7D28E17F72";
    assert!(check_md5(b"abc", digest, 0).is_ok());
    assert!(check_md5(b"abd", digest, 0).is_err());
}

#[test]
fn ameba_addressed_xmodem_and_sector_commands() {
    use crate::ameba::*;
    let frame = frame(FLASH + 0x6000, 0, &[1, 2, 3]);
    assert_eq!(frame.len(), 1032);
    assert_eq!(&frame[..10], &[2, 0, 255, 0, 96, 0, 8, 1, 2, 3]);
    assert!(frame[10..1031].iter().all(|b| *b == 255));
    assert_eq!(frame[1031], 113);
    assert_eq!(sectors(0x20, 0x12a000, 257), [32, 0, 160, 18, 1, 1]);
    assert_eq!(word(LOADER), RAM + 0x21);
}

#[test]
fn ameba_and_esp_images_are_not_interchangeable() {
    let mut header = [0xff; 32];
    header[..8].copy_from_slice(b"81958711");
    header[12..16].copy_from_slice(&0x0c00_0020u32.to_le_bytes());
    assert_eq!(crate::ameba::offset(&header), Ok(0x6000));
    assert!(crate::ameba::check(0, &header).is_err());
    assert!(crate::ameba::check(0x6000, &header).is_err());
    assert!(check_image(Chip::S3, 0, &header).is_err());
}
