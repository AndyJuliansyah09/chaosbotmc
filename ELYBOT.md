# ChaosBot · ElyBot, Home dan notifikasi

Basis paket ini adalah `AndyJuliansyah09/chaosbotmc`, branch `main`, commit `d4d4f411ad0077ad4f720100db3bb13de8f42991`. Paket hanya berisi sumber. Tidak ada akun ElyBot, konfigurasi produksi, isi database atau hasil login di dalamnya.

## Membaca hasil pengujian

Tes memakai Node.js 24, server protokol Minecraft di loopback, HTTP tiruan untuk WAHA, SQLite sementara dan simulasi fisika Prismarine. Untuk mengulangi tes dari direktori hasil ekstraksi, gunakan perintah di bawah ini dengan Node 24. Langkah pertama membutuhkan paket npm tersedia di cache atau registry.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run test:ely
```

Untuk pengujian ini jangan jalankan `npm start`, `launch-hybrid.cjs`, `launch-waha-local.cjs` atau `update-chaosbot`. Launcher membaca akun dan tujuan sebenarnya bila file produksi tersedia. Tes ElyBot membuat fixture sendiri dan menolak koneksi Node di luar loopback. Build frontend dapat diperiksa dengan nilai contoh `BOTMC_API_ORIGIN=https://api.botmc.test` melalui `npm run build:frontend`.

## Konfigurasi server yang perlu dicocokkan

Bagian JSON berikut memperlihatkan kunci tambahan pada konfigurasi yang sudah ada. Semua contoh ID dan pesan di sini sengaja kosong. Pertahankan host, versi, kredensial, akun, pengaturan dashboard, dan opsi bot lama. Jangan menimpa konfigurasi yang ada dengan potongan ini.

```json
{
  "server": {
    "observe": true,
    "globalTab": false,
    "worlds": {
      "survival": { "ids": [], "confirmation": "", "command": "", "revision": 1 },
      "resource": { "ids": [], "confirmation": "", "command": "", "revision": 1 },
      "spawn": { "ids": [], "confirmation": "" },
      "lobby": { "ids": [], "confirmation": "" }
    },
    "deathTemplates": []
  },
  "members": { "maxElyBots": 10 },
  "ely": {
    "setHome": "/sethome elybot",
    "homeSuccess": "",
    "home": "/home elybot",
    "spawn": "/spawn",
    "vault": "/pv 1",
    "vaultTitle": "",
    "tpaRequest": "",
    "tpaHere": "",
    "accept": "",
    "snapshot": false
  }
}
```

- **Identitas world.** Gunakan nilai level yang benar-benar diterima saat login atau respawn, misalnya `worldState.name` atau `worldName`. ID yang sama pada dua world dianggap ambigu. Jika demikian, sediakan pesan sistem unik yang cocok persis pada `confirmation`. ElyBot menunggu di tanah bila world tidak dikenal. Ia mengabaikan chunk dan entity dari world sebelumnya. Untuk pindah world, isi `command` dengan perintah server yang benar. Ubah `revision` ketika world direset agar peta baru tidak memakai progres lama.
- **Tablist.** Biarkan `globalTab` bernilai false sebelum ada bukti bahwa daftar pemain di spawn juga meliputi world lain. Pemain terlihat di spawn boleh memicu resume. Pemain yang tidak tampak dari spawn saja tetap berstatus tidak diketahui. Jika daftar terpisah, siapkan pengamat biasa pada world yang perlu dipantau. Keberadaan di tablist tidak memberikan koordinat.
- **Pendaratan.** Konfirmasi server harus sesuai dengan `homeSuccess` persis setelah format warna dihapus. Cocokkan format named home yang didukung server dan pastikan slot khusus tersedia. Tanpa konfirmasi, operasi ditahan di tanah. Tentukan judul vault sebenarnya untuk `vaultTitle`. Hanya roket di slot container yang akan diambil. Perintah teleport memeriksa world tujuan dan perubahan lokasi. Saat kembali ke home, posisi juga harus dekat titik tersimpan.
- **TPA.** Gunakan satu penanda `{player}` dalam pola sistem yang unik dan perintah penerimaan yang menentukan nama. Misalnya hanya pada fixture, `TPA {player} here` dan `/tpaccept {player}`. Pola permintaan `tpahere` harus dibedakan. Jika server tidak memungkinkan verifikasi ini, biarkan kolom kosong. TPA udara mati secara default. Pemain yang diterima di udara dapat jatuh.
- **Death Notify.** Pengenalan standar mencakup translation key kematian dan pesan tengkorak. Bila server punya format berbeda, tambahkan pesan literal berisi satu `{player}` pada `deathTemplates`. Contoh fixture adalah `[GC] {player} has fallen`. Pesan custom diperiksa terhadap tablist terkini atau 30 detik terakhir. Kecocokan chat biasa ditolak.
- **WAHA.** Notifikasi otomatis masuk ke grup Death Notify dari `b!groupset` atau ID grup yang tersedia dalam `notify.whatsappChatId`. WAHA perlu menerima `/api/sendText`. Langganan event `message.ack` dapat memberi status konfirmasi tambahan. HTTP sukses berarti WAHA menerima permintaan. Timeout setelah server menerima pesan masih berpotensi menghasilkan duplikat saat dicoba kembali. Jika snapshot aktif, peta PNG top-down memakai kolom yang tersedia dan dikirim sebagai caption gambar. Ketika gambar tidak tersedia atau endpoint menolak format, bot memakai teks. Tampilan 3D interaktif tetap menggunakan Viewer terpisah.
- **Proxy.** Gunakan properti `"proxy": "ELY01"` pada bot dan simpan URL SOCKS5 dalam variabel lingkungan VPS `BOTMC_PROXY_ELY01`. Gunakan pengelola rahasia untuk menyimpan nilai beserta kredensialnya. URL dan password proxy tidak dikirim ke dashboard. Bila proxy wajib gagal, koneksi game tidak dialihkan langsung. Ini mengatur socket Minecraft, bukan lalu lintas otorisasi Microsoft atau WAHA. Tetapkan versi protokol server yang cocok untuk autentikasi Microsoft.
- **Kapasitas.** Nilai awal kuota ElyBot adalah 10. Konfigurasi lama `maxBots`, `maxPerMember` dan `limits.maxViewDistance` tetap berlaku. Pengaturan 10 pekerja di fixture menguji pembagian wilayah. Kapasitas VPS untuk 10 koneksi aktual perlu diukur terpisah.

## Pemakaian setelah konfigurasi divalidasi

Pemilik menambahkan sendiri bot permanen. Untuk menjadikannya ElyBot bersama, putuskan koneksi bot lalu pilih **Utility → ElyBot → Pengaturan → Jadikan ElyBot**. Admin dapat mengelola bot khusus tanpa pemilik. Bot yang sudah mengikuti patroli dapat dikendalikan seluruh member aktif, termasuk akses koordinat dan riwayat grup. Kontrol inventory manual, macro, auto-hit, dan fishing tidak berjalan bersamaan dengan ElyBot. Untuk melepasnya, pilih Safe Stop, tunggu mendarat dan berstatus IDLE, lalu putuskan koneksi di My Bot.

**Perintah WA untuk langganan pribadi**

| Perintah | Hasil |
|---|---|
| `b!notify death Kurazim` | Pantau kematian |
| `b!notify player online Kurazim` | Pantau masuk dan keluar |
| `b!notify online Kurazim` | Bentuk lama tetap didukung |
| `b!notify player online Kurazim off` | Hentikan hanya langganan pengirim |
| `b!notify death Kurazim off` | Matikan hanya langganan kematian pengirim |
| `b!notify list`, `b!notify player list`, `b!notify death list` | Daftar langganan pribadi |
| `b!notify player status Kurazim`, `b!notify player history Kurazim` | Status dan kejadian terpantau |

Pemain yang muncul pada sampel awal tidak dikirim sebagai notifikasi massal. Keluar dikonfirmasi setelah hilang sekitar 15 detik dari sumber yang masih tersedia. Perintah anggota hanya mengubah data akun yang terverifikasi. Jika WAHA melaporkan ID LID dan nomor berbeda, admin perlu mencocokkan alias lewat formulir Member. Alias yang sudah terikat ke akun lain ditolak. Status aktif global di panel admin tetap terpisah dari daftar langganan.

**Perintah bersama dengan awalan `b!elybot`**

| Perintah sesudah awalan | Kegunaan |
|---|---|
| `help`, `list`, `status [bot]`, `config` | Petunjuk, status dan konfigurasi yang belum tersedia |
| `start`, `pause`, `resume`, `stop`, `land`, `standby`, `refill` | Tambahkan nama untuk memilih satu bot. Jika kosong, semua ElyBot ikut |
| `target Kurazim`, `target list`, `target remove Kurazim` | Menambah dan menghapus target. Target tetap dipantau bila masih dimiliki member lain |
| `target info Kurazim`, `target history Kurazim` | Posisi terakhir dan riwayat pengamatan |
| `orbit stop [bot]` | Lepas orbit selama 60 detik |
| `area -8000 -8000 8000 8000` | Urutan X min, Z min, X maks, Z maks, inklusif |
| `world survival`, `world resource`, `world both` | Satu bot bergantian per putaran atau banyak bot dibagi per world |
| `altitude 700 [bot]` | Ubah ketinggian. Radius radar tidak dipotong berdasarkan Y |
| `auto on`, `auto off` | Aktifkan atau matikan standby otomatis |
| `radar`, `online`, `offline`, `tracking`, `lastseen Kurazim`, `history 2` | Data saat ini dan riwayat halaman berikutnya |
| `progress`, `cycle`, `stats`, `map`, `health`, `supply`, `logs` | Cakupan, stok dan catatan operasi |
| `tpa add Steve [bot]`, `tpa remove Steve [bot]`, `tpa list [bot]`, `tpa air on [bot]`, `tpa off [bot]` | Pengaturan oleh pemilik atau admin |

ElyBot meminta render 6 chunk, lalu menyesuaikan jarak jalur dengan kolom yang benar-benar tersedia. Batas teknis satu area adalah delapan juta chunk, dengan sisi minimal 64 blok. Peta menandai cakupan kolom saat radar berjalan. Persentase ini tidak menjamin server telah mengirim semua entity di tiap chunk. Bot mengisi celah yang tertinggal, menyimpan checkpoint dan memulai putaran baru setelah cakupan penuh. Putaran terpisah untuk setiap world dan versi area.

Ketinggian awal Y=500 dapat diubah ke 700 atau nilai lain. Pemeriksaan durability mempertimbangkan ketinggian dan perkiraan waktu turun sehingga bot dapat menolak lepas landas jika cadangan tidak cukup. Ketika semua target offline selama 30 detik setelah konfirmasi, bot mengupayakan pendaratan, verifikasi home dan teleport ke spawn. Stop manual mengalahkan resume otomatis. Cadangan firework sebelum lepas landas minimal 64. Saat tersisa 32 atau durability mendekati cadangan turun, prioritas beralih ke landing. Di medan ekstrem, kondisi jatuh ketika reconnect atau chunk yang terlambat, keselamatan tidak dapat dijamin.

## Data dan pemulihan

- SQLite operasional berada di `data/operations.sqlite` atau `BOTMC_OPERATIONS_DB`. Pakai file berbeda untuk setiap instalasi. Database sesi Rust dan macro yang ada tetap terpisah.
- Pada pembukaan pertama, file konfigurasi dicadangkan ke `operations.sqlite.pre-migration.json`. Migrasi akun, alias, pengaturan grup dan langganan dilakukan secara transaksional. Setelah itu SQLite menjadi sumber data member. Konfigurasi JSON juga disinkronkan untuk kompatibilitas. Pengaturan koneksi dan akun Minecraft tetap di konfigurasi lama.
- Observasi, notifikasi, dan audit disimpan selama 30 hari. Peta, checkpoint, target dan pengaturan bersama tetap tersimpan. ID webhook untuk deduplikasi berlaku satu hari.
- Saat memindahkan instalasi, pertahankan direktori `data/`, konfigurasi dan kunci lama. Cadangkan database beserta berkas WAL ketika worker berhenti. Untuk rollback gunakan kode awal dan cadangan data dari titik waktu yang sama. Cadangan konfigurasi bersifat privat.
- Landing, refill, teleport, TPA, dan deteksi kematian custom masih memerlukan fixture yang sesuai dengan format server sebenarnya. Belum ada hasil kirim grup WA atau uji server produksi dalam paket ini.
