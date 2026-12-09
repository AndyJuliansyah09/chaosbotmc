# BOTMC Tahap 3

## Prismarine Viewer

- Masuk ke BotMC lalu buka **My Bot** atau **Utility** dan pilih **Prismarine Viewer**.
- Pilih bot yang sudah online. Kamera mengikuti posisi dan arah pandang bot secara langsung. Pemain serta entitas yang diterima bot dapat tampil di viewer.
- Viewer hanya untuk memantau, dengan target hingga 30 FPS dan satu siaran aktif untuk setiap proses BotMC. Tutup tab viewer untuk memberi giliran pada sesi lain.
- Jika bot pindah dunia atau terputus, muat ulang viewer setelah bot siap kembali.

Untuk mengaktifkan member pertama kali, ikuti TAHAP-2.md. Arahkan reverse proxy HTTPS member ke listener `127.0.0.1:3008` dan teruskan WebSocket untuk `/viewer/live/socket.io/`. Admin tetap mengakses listener privat `127.0.0.1:3007`.
