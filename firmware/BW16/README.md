# Firmware BW16 · RTL8720DN

[Upload BIN BW16](https://github.com/Valzzsxs/VALZ-WebFlasher/upload/main/firmware/BW16) ke branch `main`. Flasher membaca offset dari header BIN. Flashloader RAM sudah tersedia di website.

- Untuk satu build lengkap, tempatkan `km0_boot_all.bin`, `km4_boot_all.bin` dan `km0_km4_image2.bin` dalam subfolder yang sama. Misalnya `firmware/BW16/Monitor-v1.0/`.
- Untuk pembaruan aplikasi dengan bootloader yang sesuai, unggah `km0_km4_image2.bin`.
- Untuk BIN gabungan, gunakan satu file terpisah. Menulis BIN gabungan akan mengganti data sistem di sektor 0x2000 hingga 0x3FFF.

Baca [panduan publikasi](../README.md) sebelum mengunggah.
