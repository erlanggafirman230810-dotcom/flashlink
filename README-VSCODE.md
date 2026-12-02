# Flashlink Studio — Deploy langsung dari VS Code ke Vercel

Paket ini bisa di-deploy langsung dari folder lokal memakai Vercel CLI. **Tidak wajib membuat repository GitHub terlebih dahulu.**

## 1. Persiapan

1. Extract `flashlink-vercel-deploy-v0.3.2.zip`.
2. Buka VS Code → **File → Open Folder** → pilih folder `flashlink-vercel-deploy` hasil extract.
3. Pastikan Node.js versi LTS sudah terpasang. Cek dari terminal VS Code:

   ```bash
   node -v
   npm -v
   ```

   Jika belum ada, install dari https://nodejs.org/ lalu restart VS Code.

## 2. Login Vercel dari terminal VS Code

Buka **Terminal → New Terminal**, lalu jalankan:

```bash
npm install -g vercel
vercel login
```

Ikuti instruksi login yang muncul di terminal/browser.

## 3. Deploy pertama kali

Pastikan terminal berada di folder project yang berisi `vercel.json`, kemudian jalankan:

```bash
vercel
```

Saat ditanya konfigurasi project:

- Set up and deploy: **Yes**
- Scope: pilih akun Vercel milikmu
- Link to existing project: **No** jika ini project baru
- Project name: misalnya `flashlink-studio`
- Directory: tekan Enter untuk folder saat ini
- Framework: **Other** jika ditanya
- Build command: kosong / None
- Output directory: `public`

Setelah deployment preview selesai dan URL diberikan, deploy ke production:

```bash
vercel --prod
```

Setelah itu website bisa dibuka melalui domain `*.vercel.app` yang diberikan Vercel.

## 4. Deploy berikutnya setelah mengubah kode

Simpan perubahan di VS Code, lalu jalankan lagi:

```bash
vercel --prod
```

Atau di Windows, double-click `deploy-vercel.bat` dari File Explorer.

## 5. Penting: agar fitur Process online benar-benar bekerja

Vercel pada paket ini meng-host **frontend** (HTML/CSS/JavaScript) saja. Media Engine Python + FFmpeg harus dijalankan di layanan backend yang mendukung Docker, misalnya Render.

Setelah backend berhasil di-deploy:

1. Salin URL backend, misalnya `https://nama-service.onrender.com`.
2. Buka `public/api-config.js`.
3. Set URL production berikut:

   ```js
   window.FLASHLINK_API_BASE = 'https://nama-service.onrender.com';
   ```

4. Simpan, lalu jalankan `vercel --prod` lagi.

Panduan backend, environment variables, Firebase Google Sign-In, dan Firestore ada di `README-VERCEL.md`.

**Jangan** memasukkan Firebase service-account JSON, private key, atau secret backend ke file frontend maupun repository Git.

## 6. Batasan yang perlu diketahui

- Website Vercel dapat dibuka dari internet, tetapi tidak bisa mengakses flashdisk laptop secara langsung dari server. Browser pengguna yang menulis hasil ke folder USB setelah pengguna memberi izin.
- Akses tulis flashdisk memerlukan browser yang mendukung File System Access API (umumnya Chrome/Edge desktop) dan koneksi HTTPS atau localhost.
- Google Login/Cloud History baru aktif setelah Firebase Web App dikonfigurasi di `public/firebase-config.js` dan backend diberi service-account secret.
- URL YouTube di aplikasi digunakan untuk preview/metadata; paket ini tidak mengekstrak atau mengunduh sembarang stream YouTube. Gunakan media yang dimiliki atau sumber unduhan yang memang memberi izin.

## Troubleshooting singkat

- `vercel is not recognized`: tutup dan buka lagi VS Code setelah instalasi Vercel CLI, lalu cek `vercel --version`.
- Login gagal: jalankan `vercel login` lagi.
- Salah folder: jalankan `dir` (Windows) dan pastikan `vercel.json` terlihat di folder aktif.
- Website tampil tetapi Process gagal: backend belum di-deploy atau URL di `public/api-config.js` belum benar.
