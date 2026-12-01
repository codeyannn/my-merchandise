# Catatan Riset Sumber Primer (PreOrderMerchApp)

Dokumen ini merangkum hasil pemeriksaan ke dokumentasi resmi sebelum penulisan `OUTLINE.md` dan implementasi `PreOrderMerchApp`.

## 1. Google Apps Script: Concurrency dan Konsistensi Data

Sumber: Dokumentasi resmi Google Apps Script (`developers.google.com/apps-script/reference/lock/lock` dan `developers.google.com/apps-script/reference/spreadsheet/spreadsheet-app`).

- `LockService.getScriptLock()` mengembalikan lock di tingkat proyek skrip untuk mencegah lebih dari satu eksekusi menjalankan bagian kritis secara bersamaan.
- `waitLock(timeoutInMillis)` menunggu hingga batas milidetik tertentu; jika gagal mendapat lock sebelum waktu habis, metode ini melempar pengecualian (exception) sehingga harus dibungkus `try...catch...finally` dan selalu memanggil `lock.releaseLock()` di blok `finally`.
- `SpreadsheetApp.flush()` memaksa seluruh perubahan sel yang masih tertunda agar segera diterapkan ke Google Sheets. Pemanggilan `flush()` sebelum `releaseLock()` penting pada kasus perebutan stok (`stock = 1`, 2 pembeli bersamaan) agar pembacaan ulang oleh eksekusi berikutnya langsung melihat baris pesanan yang baru ditulis.

## 2. Google Apps Script: CacheService dan Kuota Eksekusi

Sumber: Dokumentasi resmi Google Apps Script (`developers.google.com/apps-script/reference/cache/cache` dan `developers.google.com/apps-script/guides/services/quotas`).

- `CacheService.getScriptCache()` menyimpan pasangan key-value sementara di memori untuk mengurangi pembacaan berulang ke Google Sheets.
- Batas teknis `Cache.put(key, value, expirationInSeconds)`:
  - Panjang key maksimal 250 karakter.
  - Ukuran value maksimal 100 KB (102.400 byte) per key.
  - Kapasitas maksimal 1.000 entri per cache (jika penuh, entri lama dibuang lebih awal; waktu kedaluwarsa bersifat saran, bukan jaminan mutlak).
  - Nilai default `expirationInSeconds` jika tidak diisi adalah 600 detik (10 menit).
- Batas kuota eksekusi Apps Script:
  - Batas waktu satu kali eksekusi skrip adalah maksimal 6 menit (baik akun Gmail konsumen maupun Google Workspace).
  - Total waktu eksekusi trigger per hari: maksimal 90 menit untuk akun Gmail konsumen, dan maksimal 6 jam untuk Google Workspace.
  - Maksimal 20 installable triggers per proyek skrip.
- Implikasi arsitektur:
  - Katalog produk, varian, sisa kuota, dan zona ongkir aman disimpan sebagai satu JSON cache (`PUBLIC_CATALOG_V1`) selama ukurannya di bawah 100 KB (katalog 1 influencer atau event rata-rata 5-15 KB).
  - Proses baca/tulis Sheets harus memakai operasi batch (`getValues()` dan `setValues()`), bukan panggilan di dalam loop.
  - Pembacaan email via `GmailApp` wajib dipisahkan ke time-driven trigger di latar belakang, bukan di endpoint yang dipanggil pembeli saat membuka halaman.

## 3. Google Apps Script: Akses Header Email untuk Verifikasi

Sumber: Dokumentasi resmi Google Apps Script (`developers.google.com/apps-script/reference/gmail/gmail-message`).

- `GmailMessage.getHeader(name)` mengambil nilai header RFC 2822 tertentu berdasarkan nama header, misalnya `Authentication-Results`, `From`, `Subject`, atau `Message-ID`.
- `GmailMessage.getRawContent()` mengambil isi mentah pesan beserta seluruh header MIME dan body dalam format RFC 822.

## 4. Verifikasi Keaslian Email (DKIM - RFC 6376 dan Authentication-Results)

Sumber: IETF RFC 6376 (DomainKeys Identified Mail) serta mekanisme header `Authentication-Results` (RFC 5451 / RFC 8601).

- DKIM bekerja dengan tanda tangan kriptografi asimetris di header `DKIM-Signature`. Server pengirim menandatangani hash isi pesan dan header inti memakai kunci privat, lalu server penerima (Gmail) memverifikasinya memakai kunci publik pada DNS pengirim (`selector._domainkey.domain`).
- Hasil verifikasi ditulis oleh server penerima di header `Authentication-Results` (contoh: `dkim=pass header.d=domainpengirim`).
- Di Apps Script, skrip memeriksa header `Authentication-Results` pada `GmailMessage` untuk memastikan `dkim=pass` dan domain penanda tangan (`header.d`) cocok dengan domain resmi yang diizinkan, sehingga email tiruan dari pengirim lain ditolak dan dicatat sebagai anomali (`REJECTED_SPOOF`).

## 5. Kanal Notifikasi SeaBank Indonesia (Temuan Risiko Integrasi)

Sumber: Situs resmi SeaBank Indonesia (`seabank.co.id`, halaman bantuan/layanan dan syarat & ketentuan).

- Alamat email resmi layanan pelanggan SeaBank Indonesia adalah `cs@seabank.co.id`, dan kontak resmi call center 1500 130.
- Dalam informasi resmi SeaBank, pemberitahuan utama aktivitas transaksi dan dana masuk dikirimkan secara otomatis melalui push notification pada aplikasi mobile SeaBank dan riwayat transaksi/e-Statement di aplikasi. Dokumentasi publik SeaBank tidak menyatakan bahwa setiap mutasi dana masuk harian otomatis memicu email notifikasi real-time ke nasabah.
- Implikasi bagi proyek:
  1. Pada fase pengembangan lokal dan demo paper, jalur ingestion email diuji memakai simulator Python (`simulator/send_bank_email.py`) dan parser di `Logic.gs` dibuat modular (`parseBankEmail()`) dengan regex yang mudah disesuaikan.
  2. Sebelum penggunaan dengan uang nyata, bendahara perlu memverifikasi apakah rekening SeaBank yang dipakai mengirimkan email notifikasi mutasi masuk. Jika SeaBank hanya mengirim push notification tanpa email, sistem dapat beradaptasi tanpa mengubah skema `BANK_EMAILS`, `BANK_MUTATIONS`, maupun pencocokan kode unik dengan memakai rekening bank penerima yang mengirim email notifikasi mutasi masuk (atau meneruskan notifikasi resmi ke inbox bendahara secara terverifikasi).
