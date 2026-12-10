# Keputusan arsitektur BotMC

- Target backend adalah Rust dengan Axum dan Tokio untuk HTTP, sesi, otorisasi, kuota dan API. SQLite adalah target penyimpanan lokal setelah migrasi data dan uji kompatibilitas. Verifikasi implementasi aktual sebelum mengandalkan target ini.
- Node.js menjalankan Mineflayer, protokol Minecraft, alur lobi, fishing dan kontrol dunia. Prismarine Viewer dan Socket.IO menangani siaran dan input. HTML, CSS dan JavaScript berjalan di browser. WAHA mengelola sesi WhatsApp.
- Gunakan komponen upstream yang terawat dan sesuai kebutuhan. Periksa API versi terkunci, lisensi dan pengujian sebelum adopsi. Pertahankan logika khusus GokilCraft yang sudah teruji. Verifikasi perilaku yang belum diketahui dengan fixture.
- Referensi upstream: https://github.com/tokio-rs/axum , https://github.com/PrismarineJS/mineflayer , https://github.com/PrismarineJS/prismarine-viewer , https://github.com/rusqlite/rusqlite .

## Implementasi mode hybrid

- Build dari root repo dengan `cargo build --locked --release --manifest-path backend/Cargo.toml`. Gunakan Node 22.13+ atau Node 24 dengan `node:sqlite`.
- Gunakan `npm run start:hybrid` untuk konfigurasi utama. Launcher lokal WAHA memakai `node launch-hybrid.cjs --waha-local` dengan config lokal WAHA yang sudah ada. Hentikan instance lama sebelum memakai port yang sama. Kembalikan entry point lama untuk rollback. Pengguna perlu login lagi saat berganti mode.
- Gateway Axum melayani port dashboard admin/member dari konfigurasi dan meneruskan HTTP, SSE, dan Socket.IO melalui https://github.com/tom-lubenow/axum-reverse-proxy . Port 3017 untuk API internal Rust, 3018 dan 3019 untuk worker HTTP Node, seluruhnya loopback. Pemeriksaan host, origin, akun, kuota, perintah game dan kontrol viewer berjalan di worker.
- Rust membaca riwayat JSONL. Penulisan log dan retensi masih berjalan di Node. Rust menulis sesi web dan tautan WAHA sekali pakai ke SQLite. Node memeriksa sesi dan revisi akun untuk HTTP, stream dan input viewer. File sesi lokal terletak di data/web-sessions.sqlite. Simpan token antarproses di lingkungan runtime.
