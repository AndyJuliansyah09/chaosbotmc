# BOTMC Tahap 2

Salin paket ke direktori BOTMC dan jalankan `npm ci` dengan Node.js 22. Cadangkan dan pertahankan `config.json` dan `data/` dari instalasi sebelumnya. Untuk instalasi baru, salin `config.example.json` menjadi `config.json`, lalu isi pengaturan server Minecraft dan dashboard.

## Konfigurasi

Tambahkan objek ini ke config.json bersama pengaturan yang sudah ada.

```json
"members": {
  "enabled": true,
  "publicPort": 3008,
  "publicUrl": "https://bot.example.com",
  "maxPerMember": 2,
  "maxBots": 4,
  "accounts": []
}
```

- Gunakan URL HTTPS untuk member dan arahkan reverse proxy atau tunnel hanya ke `http://127.0.0.1:3008`. Pertahankan dashboard admin di `127.0.0.1:3007` dan buka melalui SSH tunnel privat. Listener publik menolak halaman dan API admin. `publicPort: 0` menonaktifkan listener publik.
- maxBots menghitung semua bot terdaftar, termasuk bot lama dan bot berhenti. maxPerMember menghitung bot yang dimiliki masing-masing member. Defaultnya 2 per member dan 4 total untuk VPS 2 GB, tanpa jaminan empat bot dapat berjalan bersamaan. Bot baru dibuat dalam mode Hemat dan mulai dalam keadaan berhenti. Mulai bertahap sambil memantau RSS dan restart PM2. Setelah upgrade RAM, sesuaikan kuota dan batas memori PM2 berdasarkan pengukuran.
- Atur BOTMC_MEMBER_KEY dan BOTMC_WAHA_HMAC_KEY di environment proses PM2. Buat dua nilai acak yang berbeda dengan menjalankan `openssl rand -hex 32` dua kali. Simpan salinan BOTMC_MEMBER_KEY secara aman karena password server yang sudah dienkripsi memerlukan kunci yang sama setelah restart.
- Pertahankan notify.whatsappUrl, notify.whatsappApiKey, notify.whatsappSession, dan notify.whatsappChatId sesuai instalasi WAHA Anda.

Pada sesi WAHA yang sama, tambahkan webhook dengan alamat HTTPS BotMC yang dapat dijangkau WAHA.

```json
{
  "url": "https://bot.example.com/hooks/waha",
  "events": ["message"],
  "hmac": { "key": "nilai-BOTMC_WAHA_HMAC_KEY" }
}
```

Restart BotMC dari environment yang memuat kedua variabel dengan `pm2 restart botmc --update-env`.

## Frontend member di Vercel

Gunakan dua subdomain HTTPS dalam satu domain. Contoh berikut memakai `bot.example.com` untuk frontend dan `api.example.com` untuk VPS. Cookie sesi tetap host-only di API dan menggunakan SameSite Strict. Browser mengakses API dengan kredensial dari frontend pada domain induk yang sama. Pratinjau dengan domain `.vercel.app` berada di situs yang berbeda dan tidak mewakili alur login produksi.

1. Jalankan BotMC dan WAHA di VPS. Arahkan `api.example.com` lewat HTTPS atau Cloudflare Tunnel ke listener member `127.0.0.1:3008`. Biarkan port admin dan WAHA privat bila WAHA satu VPS.
2. Di `config.json`, atur `members.publicUrl` ke `https://bot.example.com` dan `members.backendUrl` ke `https://api.example.com`. Pertahankan `BOTMC_MEMBER_KEY` saat memindahkan konfigurasi terenkripsi. Mulai ulang BotMC. Ubah alamat webhook WAHA ke `https://api.example.com/hooks/waha`.
3. Di proyek Vercel, gunakan root repo dan konfigurasi `vercel.json`. Isi variabel build `BOTMC_API_ORIGIN=https://api.example.com`, lalu pasang custom domain `bot.example.com`. Gunakan commit yang sama di VPS dan Vercel saat merilis perubahan UI/API.
4. Buka halaman Home sebagai tamu. Dari member terdaftar kirim `b!webme`, buka tautannya, cek My Bot, Macro Builder, Chat, Viewer, dan logout. Uji kirim notifikasi WAHA. Jangan gunakan link verifikasi lama setelah alamat berubah.

Vercel mengirim dokumen HTML dan aset frontend. API, stream chat, tekstur dinamis, Viewer dan koneksi Minecraft tetap dilayani VPS. Jalankan `npm run build:frontend` dengan `BOTMC_API_ORIGIN` untuk menghasilkan berkas host statis di `dist/vercel`. Untuk kembali ke satu host, kosongkan `members.backendUrl` dan kembalikan `members.publicUrl` serta webhook ke domain HTTPS VPS.

## Pemakaian

1. Masuk dengan password admin yang sudah ada. Buka **Kelola member**, lalu tambahkan ID pengirim yang dilaporkan WAHA, misalnya `628123456789@c.us` atau `123456789@lid`. Gunakan ID yang konsisten untuk jalur perintah yang dipakai member.
2. Member terdaftar dapat mengirim perintah melalui DM atau grup alert yang terkonfigurasi. Semua balasan perintah dikirim melalui DM kepada pengirim. Link login berlaku 10 menit dan hanya dapat digunakan sekali. Sesi web berlaku 12 jam. Restart BotMC membatalkan link dan sesi yang sedang aktif.
3. Semua akun member masuk memakai link WhatsApp sekali pakai. Perubahan akun membatalkan sesi dan link lama.
4. Tambah bot offline dari menu My Bot. Jika server Minecraft meminta password server, masukkan melalui dashboard admin privat. Konfigurasi bot dengan jenis autentikasi lama tetap tersimpan dalam keadaan dinonaktifkan.
5. Bot yang sudah ada tetap milik admin bila belum memiliki owner. Untuk memberi member akses ke bot lama, isi field owner pada entri bot yang sesuai dengan ID WhatsApp member yang terdaftar saat proses berhenti, lalu mulai proses kembali. Jika bot lama menyimpan password langsung di config.json, ganti melalui **Ubah password server Minecraft** untuk menyimpannya dalam format terenkripsi.

| Perintah | Fungsi |
| --- | --- |
| b!web | Buka Dashboard sendiri dengan statistik dan status bot |
| b!webme | Masuk ke menu Bot Saya untuk mengelola koneksi bot |
| b!add | Buka Bot Saya untuk menambah bot |
| b!status atau b!bots | Lihat status bot sendiri |
| b!control NamaBot start | Jalankan bot sendiri. Aksi lain adalah stop, restart, fish-on, dan fish-off |
| b!players atau b!log | Buka Dashboard, lalu pilih **Pemain dan log** di kartu bot atau dari tab Utility |
| b!tagme grief on | Aktifkan mention grief. Pakai off untuk mematikan. Jenis lain adalah unknown, custom_weapon, watch, invisible, dan bot |

Navbar member memuat Home, Chat, My Bot, Utility, dan Profile. Chat mengirim pesan biasa melalui bot milik member. Untuk menambah bot, buka My Bot dari link b!webme. Kontrol web 3D, inventory, dan hotbar masuk Tahap 3.

[Dokumentasi webhook WAHA](https://waha.devlike.pro/docs/how-to/events/) · [Dokumentasi autentikasi Minecraft](https://github.com/PrismarineJS/node-minecraft-protocol/blob/master/docs/API.md)

