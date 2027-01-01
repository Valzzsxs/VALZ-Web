# Firmware VALZ

Masuk ke folder [ESP32](ESP32/) atau [BW16](BW16/), klik **Add file → Upload files**, pilih satu atau beberapa `.bin`, lalu **Commit changes** ke `main`. Setelah [build dan deployment](https://github.com/Valzzsxs/VALZ-Web/actions/workflows/pages.yml) berhasil, buka [katalog](https://valzzsxs.github.io/VALZ-Web/). Tidak perlu mengedit JSON, HTML atau branch `gh-pages`.

Untuk menambahkan keterangan, simpan file teks UTF-8 dengan nama dasar yang sama di samping BIN. Misalnya `Monitor-v1.bin` dan `Monitor-v1.txt`. Tulis board, fitur, versi, atau petunjuk penggunaan di TXT. Katalog menampilkan maksimal 2.000 karakter dan bisa mencari isi keterangan. Jika BIN sudah ada, cukup tambahkan TXT melalui **Add file → Create new file**. Keterangan juga bersifat publik.

- Nama file, subfolder, ukuran, dan SHA-256 dibuat otomatis. Ekstensi `.BIN` juga diterima.
- Satu BIN bisa langsung diletakkan di folder board. Untuk satu rilis dengan beberapa BIN, simpan semua bagian build yang sama dalam satu subfolder khusus, misalnya `BW16/Monitor-v1.0/`. Tombol **Flash all** menyiapkan seluruh isi subfolder itu. Pisahkan tiap versi dan varian board.
- Ganti atau hapus file di `main` untuk memperbarui katalog. Menghapus file dari katalog tidak menghapus riwayat Git.
- Hanya bagikan BIN yang boleh dipublikasikan. Repo dan website ini terbuka untuk umum. Periksa apakah firmware menyimpan sandi Wi-Fi, token, atau data pribadi sebelum upload.

File di luar folder board dikenali dari header standar bila memungkinkan. File dengan target yang belum jelas tetap dapat diunduh. File kosong, tersembunyi, tautan simbolis, dan pointer Git LFS dilewati.
