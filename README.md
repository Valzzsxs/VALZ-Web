# VALZ Firmware Library & Web Flasher

Flashing firmware [ESP32](https://valzzsxs.github.io/VALZ-WebFlasher/#esp32) dan [BW16 (RTL8720DN)](https://valzzsxs.github.io/VALZ-WebFlasher/#bw16) melalui USB langsung dari browser. Rust dikompilasi ke WebAssembly untuk menjalankan kedua protokol. File BIN diproses di perangkat pengguna tanpa esptool-js, CDN, analitik, atau backend.

[Alamat GitHub Pages](https://valzzsxs.github.io/VALZ-WebFlasher/) · [Build dan deployment](https://github.com/Valzzsxs/VALZ-WebFlasher/actions/workflows/pages.yml) · [Pengaturan Pages](https://github.com/Valzzsxs/VALZ-WebFlasher/settings/pages)

**Status pengujian** — Seluruh keluarga chip di bawah sudah masuk pengujian simulasi. Pengujian pada perangkat fisik masih diperlukan. Gunakan papan pengembangan dengan data yang sudah dicadangkan untuk percobaan pertama.

## Katalog dan publikasi BIN

Halaman [Firmware Library](https://valzzsxs.github.io/VALZ-WebFlasher/) menampilkan semua rilis di [folder firmware](firmware/). Pilih board atau cari nama file dan versi. **Download** menyimpan BIN. **Flash** memuat file ke flasher yang sesuai. **Flash all** memuat satu set BIN dari subfolder yang sama. Sebelum masuk antrean, ukuran dan SHA-256 setiap file dicocokkan dengan katalog. Penulisan ke board tetap memerlukan konfirmasi.

Untuk menerbitkan firmware, buka [upload ESP32](https://github.com/Valzzsxs/VALZ-WebFlasher/upload/main/firmware/ESP32) atau [upload BW16](https://github.com/Valzzsxs/VALZ-WebFlasher/upload/main/firmware/BW16), unggah BIN lalu commit ke `main`. GitHub Actions membangun dan menerbitkan ulang halaman. Katalog diperiksa saat dibuka, saat tab kembali aktif, dan setiap menit selama halaman katalog terlihat. Semua file dalam repositori ini bersifat publik.

Baca [panduan folder dan penamaan](firmware/README.md) untuk paket multi-BIN dan penentuan offset. Untuk file lokal, pilih [Web Flasher](https://valzzsxs.github.io/VALZ-WebFlasher/#flasher) lalu **Add files**.

## BW16 · Realtek AmebaD

1. Buka [mode BW16](https://valzzsxs.github.io/VALZ-WebFlasher/#bw16) di Chrome atau Edge desktop. Hubungkan board lewat USB data atau adaptor USB–UART pada port LOG. Tutup serial monitor lain.
2. Pilih **115200 baud** lalu **Connect device**. Pilih port board. Jika tidak otomatis masuk mode unduh, tahan **BOOT** atau **UART DOWNLOAD**, tekan dan lepas **RESET**, lalu lepas **BOOT** saat menghubungkan. Ikon roda gigi menyediakan opsi manual tanpa sinyal boot otomatis.
3. Pastikan kapasitas 2 atau 4 MiB sesuai modul. Pilih **Add files** untuk memasukkan tiga BIN dari build yang sama. Pembaruan aplikasi saja bisa memakai `km0_km4_image2.bin` jika kedua bootloader sudah cocok. File flashloader RAM sudah disertakan.
4. Periksa daftar sektor sebelum menekan **Flash firmware**. Biarkan **Verify after flash** aktif. Jaga sambungan USB sampai verifikasi selesai. Tekan **RESET** jika modul tidak otomatis menjalankan aplikasi.

| BIN standar | Offset relatif | Alamat Realtek |
| --- | ---: | ---: |
| `km0_boot_all.bin` | `0x0000` | `0x08000000` |
| `km4_boot_all.bin` | `0x4000` | `0x08004000` |
| `km0_km4_image2.bin` | `0x6000` | `0x08006000` |

Mode BW16 menentukan offset dari header, termasuk jika file diganti nama. File gabungan yang dimulai dari KM0 dan memuat kedua bootloader serta Image2 juga diterima. **BIN gabungan turut mengganti data sistem di `0x2000–0x3FFF`**. Untuk mempertahankan dua sektor itu, gunakan file terpisah. Format OTA, Image2 satu inti, layout khusus dan chip selain target ini belum didukung. Gunakan firmware tepercaya yang sesuai ukuran flash. Pemeriksaan header dan verifikasi byte tidak menjamin aplikasi bisa boot.

Flasher menunggu prompt UART, memuat helper ke SRAM bila perlu, memeriksa respons loader dan membaca ID JEDEC dua kali. Pilihan board menentukan keluarga chip. ID JEDEC hanya menunjukkan jenis memori flash. Protokol XMODEM AmebaD mengirim blok 1 KiB beralamat dan memeriksa balasan tiap blok. **Verify** membaca kembali dan membandingkan semua byte file. Penghapusan BW16 hanya mencakup sektor file yang dipilih. Tombol penghapusan seluruh chip tersedia di mode ESP32. Putuskan koneksi sebelum berganti mode. Masing-masing mode menyimpan antrean file sendiri selama halaman terbuka.

## ESP32

1. Gunakan Chrome atau Edge desktop yang mendukung Web Serial. Buka halaman melalui HTTPS atau localhost. Sambungkan board dengan kabel USB data dan tutup aplikasi lain yang memakai port.
2. Mulai pada **115200 baud**, klik **Connect device**, lalu pilih port board. Periksa nama chip, ID JEDEC, dan kapasitas flash yang muncul.
3. Pilih **Add files** atau tarik satu atau beberapa file `.bin`. Masukkan offset dalam heksadesimal dengan awalan `0x` atau dalam byte desimal.
4. Cocokkan **setiap offset** dengan perintah flash hasil build atau `flasher_args.json`. Saran berdasarkan nama file bisa keliru, terutama untuk firmware gabungan.
5. Aktifkan **Verify after flash** dan **Auto-reset device** bila diinginkan. Klik **Flash firmware**, periksa rentang sektor di dialog konfirmasi, lalu lanjutkan. Jaga daya tetap tersambung sampai operasi selesai.
6. Untuk membaca keluaran aplikasi, buka **Serial monitor**, pilih baud sesuai program, lalu klik **Start monitor**. Bila bootloader masih terhubung, tombol ini mengirim reset untuk menjalankan aplikasi. Pilih terminator LF, CRLF, CR, atau None saat mengirim teks. Klik **Stop monitor** sebelum flashing berikutnya.

**Verify** memeriksa semua file terhadap isi flash tanpa menulis. **Erase flash** menghapus seluruh isi flash, termasuk bootloader, tabel partisi, aplikasi dan NVS. Tindakan ini memerlukan konfirmasi terpisah. Flash biasa otomatis menghapus sektor yang dituju saja. Seluruh sektor terakhir ikut terhapus walaupun BIN hanya mengisi sebagiannya.

### Chip dan contoh offset bootloader

| Chip | ID image | Offset bootloader terpisah | Simulasi | Board fisik |
| --- | ---: | --- | --- | --- |
| ESP32 | 0 | `0x1000` | Lulus | Belum diuji |
| ESP32-S2 | 2 | `0x1000` | Lulus | Belum diuji |
| ESP32-S3 | 9 | `0x0` | Lulus | Belum diuji |
| ESP32-C3 | 5 | `0x0` | Lulus | Belum diuji |
| ESP32-C5 | 23 | `0x2000` | Lulus | Belum diuji |
| ESP32-C6 | 13 | `0x0` | Lulus | Belum diuji |
| ESP32-H2 | 16 | `0x0` | Lulus | Belum diuji |

Contoh umum untuk file lain adalah `partitions.bin` di `0x8000`, `boot_app0.bin` di `0xE000`, dan aplikasi di `0x10000`. Banyak image gabungan dimulai di `0x0`. Pakai alamat dari pembuat firmware untuk layout yang sebenarnya. Aplikasi tunggal membutuhkan bootloader dan tabel partisi yang sudah sesuai.

### Proteksi dan batasan

- Semua file dicek sebelum perintah penghapusan pertama. Offset harus kelipatan `0x1000` (4 KiB). File kosong, sektor bertumpuk, kesalahan aritmetika alamat, dan rentang melebihi kapasitas ditolak.
- Misalnya pada ESP32-C5 dengan flash 4 MiB, batas akhir eksklusif adalah `0x400000`. BIN 4,25 MiB akan ditolak, bahkan di offset nol. Untuk aplikasi mulai di `0x10000`, ruang sampai ujung flash hanya 3,9375 MiB. Ukuran partisi aplikasi bisa lebih kecil lagi.
- ID JEDEC dibaca dua kali. Chip atau kapasitas yang tidak dikenali, Secure Download Mode, Secure Boot, dan flash encryption aktif menghentikan koneksi flasher. Tidak ada pengubahan eFuse.
- Pemeriksaan ID target dilakukan pada header image ESP yang dikenali. Program tidak memvalidasi semua format BIN, layout partisi, tanda tangan firmware, atau sumber file. Gunakan firmware tepercaya. MD5 digunakan untuk mengecek kesamaan data setelah transfer.
- Implementasi ROM SPI NOR memakai 24 bit alamat. Pada flash lebih dari 16 MiB, akses dibatasi ke 16 MiB pertama dan penghapusan penuh dinonaktifkan. SPI NAND, penulisan terenkripsi, dan loader stub tidak didukung.
- Flash dan monitor bergantian memakai satu port. Putusnya sambungan saat menulis dapat meninggalkan firmware tidak lengkap. Sambungkan kembali dalam mode download dan ulangi dengan set file yang benar.

## Build lokal

Gunakan Rust melalui rustup, Bash, Node.js 22 atau lebih baru untuk tes, dan Python 3.11+ untuk katalog dan server lokal. Perintah berikut juga bisa dijalankan dari WSL.

```bash
git clone https://github.com/Valzzsxs/VALZ-WebFlasher.git
cd VALZ-WebFlasher
rustup toolchain install 1.90.0 --profile minimal --component rustfmt,clippy --target wasm32-unknown-unknown
rustup override set 1.90.0
cargo install wasm-bindgen-cli --version 0.2.104 --locked --bin wasm-bindgen
bash scripts/build.sh
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist
```

Buka [localhost:8080](http://localhost:8080/). Tidak perlu npm install. Versi CLI wasm-bindgen harus sama dengan crate di Cargo.lock. Situs hasil build berada di `dist/` dan semua URL aset relatif agar berfungsi pada subpath GitHub Pages.

## Pengujian

```bash
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo clippy --locked --target wasm32-unknown-unknown -- -D warnings
cargo test --locked
bash scripts/build.sh
node --test tests/*.test.mjs
```

Tes antarmuka memakai Chromium dan port Web Serial virtual. Jalankan setelah build.

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install playwright==1.55.0
python -m playwright install chromium
python tests/browser.py
```

Untuk memakai Chrome yang sudah terpasang, set variabel `CHROME_BIN` ke path executable Chrome. Simulasi menguji paket terfragmentasi, checksum, deteksi tujuh target, multi-BIN, proteksi kapasitas, penolakan blok, verifikasi gagal, erase dan penguncian stream. Tes browser juga memeriksa dialog, offset kustom, tombol reset dan komunikasi teks. Simulator hanya dipakai dalam pengujian.

### Validasi hardware yang masih dibutuhkan

- Bandingkan chip dan kapasitas hasil deteksi dengan spesifikasi modul. Coba USB-UART dan USB Serial/JTAG bawaan secara terpisah.
- Periksa urutan DTR/RTS, mode BOOT manual, stabilitas pada 115200, 230400, 460800 dan 921600 baud, serta kemunculan ulang port USB setelah reset.
- Gunakan firmware uji yang diketahui benar. Uji image tunggal dan multi-BIN, lalu pastikan boot, output monitor dan verifikasi sesuai. Bandingkan isi flash dengan alat independen.
- Uji penghapusan penuh hanya pada board yang boleh dikosongkan. Pulihkan bootloader, partisi dan aplikasi setelahnya.

## GitHub Pages

Situs ini memakai **Settings → Pages → Deploy from a branch → gh-pages → / (root)**. Branch `main` menyimpan kode sumber. Branch `gh-pages` berisi hasil build dan dikelola otomatis. Lakukan perubahan di `main`, karena isi branch publikasi diganti saat rilis berikutnya.

Workflow [pages.yml](.github/workflows/pages.yml) menguji Rust, mengompilasi WASM, menjalankan tes Node dan Chromium, lalu mengunggah folder `dist/` sebagai artefak **valz-web-flasher**. Push ke `main` atau **Run workflow** pada branch `main` memublikasikan artefak yang lulus tes ke `gh-pages`. Pull request hanya menjalankan build dan tes.

Job **publish** memperbarui branch situs, memeriksa apakah pemicu build Pages diperlukan, lalu membandingkan [versi situs](https://valzzsxs.github.io/VALZ-WebFlasher/version.txt) serta file HTML, JavaScript dan WASM publik dengan hasil build. Workflow memakai izin bawaan GitHub Actions untuk menulis ke branch publikasi dan meminta build Pages. Tidak diperlukan token pribadi.

## Struktur

| File | Tanggung jawab |
| --- | --- |
| [src/protocol.rs](src/protocol.rs) | SLIP, checksum XOR, framing, parsing status ROM dan perbandingan MD5 |
| [src/target.rs](src/target.rs) | Chip ID, register SPI, kapasitas JEDEC dan validasi rentang |
| [src/engine.rs](src/engine.rs) | Sinkronisasi, baud, deteksi, penulisan per blok 1 KiB, penghapusan dan verifikasi |
| [src/ameba.rs](src/ameba.rs) | Validasi image KM0, KM4 dan Image2 serta pembentukan paket BW16 |
| [src/engine/bw16.rs](src/engine/bw16.rs) | Boot RAM, ID flash, XMODEM, penghapusan sektor dan verifikasi baca balik BW16 |
| [scripts/catalog.py](scripts/catalog.py) | Membuat indeks firmware dan menyalin BIN ke hasil build berdasarkan SHA-256 |
| [web/library.js](web/library.js) | Pencarian, filter, pengunduhan dan pemeriksaan BIN sebelum masuk antrean |
| [web/serial.js](web/serial.js) | Web Serial, pembacaan dengan timeout, buka ulang port dan sinyal reset |
| [web/app.js](web/app.js) | Pemilihan file, konfirmasi, progres, kecepatan transfer dan monitor |
| [tests/rom.mjs](tests/rom.mjs) | Model ROM independen untuk pengujian lokal dan CI |
| [tests/ameba.mjs](tests/ameba.mjs) | Model ROM, flashloader dan UART BW16 untuk pengujian transfer, file rusak dan port terputus |

ROM ESP32 menghapus rentang secara sinkron melalui `FLASH_BEGIN`. Penghapusan penuh dibagi per 256 KiB dan setiap bagian diverifikasi terhadap byte `0xFF`. Penulisan mengikuti urutan file, dengan padding `0xFF` pada blok terakhir. Verifikasi memeriksa isi file yang dibulatkan ke 4 byte. Transfer tanpa kompresi dapat lebih lambat daripada flasher yang memakai stub.

### Sumber BW16

[Flashloader RAM](vendor/imgtool_flashloader_amebad.bin) disertakan tanpa perubahan dari [Ameba-AIoT/ameba-arduino-d](https://github.com/Ameba-AIoT/ameba-arduino-d/blob/226d0b1b6f1b9642b67b3a77f35a3daa0472c85e/Arduino_package/ameba_d_tools_linux/tools/linux/image_tool/imgtool_flashloader_amebad.bin) dengan [lisensi MIT](web/Ameba-LICENSE.txt). SHA-256 `9307121385cb390dfd2da64da2c6c515f17b5a9556b3d04021487c9b9f220b55`. Biner ini tertanam di WASM dan dimuat ke RAM melalui UART. Referensi protokol tersedia di [SDK AmebaD](https://github.com/Ameba-AIoT/ameba-rtos-d/blob/main/component/soc/realtek/amebad/app/xmodem/xmodem_rom.h) dan [rtltool](https://github.com/openshwprojects/FlashTools/blob/c7ae400e0c37ef794e86a209222d76bac81d26ba/Realtek/AmebaD_FlashTool/RTL872xDx/rtltool.py).

## Pemecahan masalah

| Gejala | Langkah |
| --- | --- |
| Web Serial unavailable | Buka HTTPS atau localhost di Chrome atau Edge desktop. Dukungan browser seluler bervariasi. |
| Port sibuk | Tutup serial monitor IDE dan tab lain yang memakai board. |
| No ROM response | Pilih 115200 baud dan aktifkan mode manual di ikon roda gigi. Tahan BOOT, tekan lalu lepaskan RESET, klik Connect device dan lepaskan BOOT. |
| Port hilang setelah reset | Tunggu USB terdeteksi kembali dan pilih port baru. Bila perlu tekan RESET pada board. |
| MD5 mismatch | Jangan mengandalkan hasil flash. Periksa offset, suplai daya, kabel data dan ulangi dengan baud lebih rendah. |

Rujukan teknis meliputi [protokol serial Espressif](https://docs.espressif.com/projects/esptool/en/latest/esp32/advanced-topics/serial-protocol.html), [definisi target Espressif](https://github.com/espressif/esptool/tree/master/esptool/targets), [Web Serial API](https://developer.chrome.com/docs/capabilities/serial) dan [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages). Font Inter disertakan dengan [SIL Open Font License](web/Inter-LICENSE.txt).
