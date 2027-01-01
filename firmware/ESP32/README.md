# Firmware ESP32

[Upload BIN ESP32](https://github.com/Valzzsxs/VALZ-WebFlasher/upload/main/firmware/ESP32) ke branch `main`. Untuk memudahkan pencarian, tulis nama board dan versi pada nama file atau subfolder.

Jika offset sudah diketahui, awali nama dengan offset heksadesimal dari log build dan tanda hubung, misalnya `0x10000-aplikasi-v1.bin`. Untuk file gabungan yang mulai di nol gunakan `0x0-nama-board-v1.bin`. Flasher membantu mengisi offset berdasarkan awalan ini. Periksa selalu sebelum menulis.

Satu subfolder boleh memuat beberapa bagian dari satu build. Jangan mencampur firmware gabungan dengan komponen terpisah atau beberapa versi dalam satu subfolder. Lihat [panduan lengkap](../README.md).
