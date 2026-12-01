# Product Requirements Document (PRD)
# PreOrderMerchApp: Aplikasi Pre-Order Merchandise Berbasis Verifikasi Email Bank

| Atribut | Nilai |
| :--- | :--- |
| **Nama Produk** | PreOrderMerchApp |
| **Versi Dokumen** | 1.1.0 |
| **Status** | Siap Implementasi (Diselaraskan dengan `OUTLINE.md`, `RESEARCH_NOTES.md`, & `antislop-ui`) |
| **Konteks Akademik** | Mata Kuliah Data Management (IK446) (Output: Paper + Aplikasi) |
| **Target Pengguna** | Pembeli Merchandise (Guest) & Admin / Bendahara Kampanye PO |
| **Tanggal Penyusunan** | 1 Desember 2026 |

---

## 1. Ringkasan Eksekutif & Masalah yang Diselesaikan

### 1.1 Latar Belakang Masalah
Penyelenggara pre-order (PO) merchandise influencer atau event skala komunitas/UMKM umumnya masih mengandalkan **Google Forms** dengan mekanisme unggah *screenshot* bukti transfer. Pola tersebut memicu tiga kegagalan tata kelola data sekaligus:
1. **Bukti pembayaran rentan manipulasi:** Verifikasi bertumpu pada gambar bukti transfer dari sisi pembeli yang mudah diedit/dipalsukan, bukan dari bukti mutasi sisi penerima.
2. **Overselling (kuota kebobolan):** Google Forms tidak memiliki mekanisme *mutual exclusion* saat dua pembeli memilih varian stok terakhir di detik yang sama.
3. **Beban rekap manual & anomali struktur data:** Daftar barang, ukuran, ongkir, dan alamat tercampur dalam satu sel teks datar (*unnormalized*), sehingga bendahara harus mencocokkan mutasi dan merekap jumlah produksi per ukuran secara manual.

### 1.2 Solusi yang Ditawarkan
**PreOrderMerchApp** menggantikan alur Google Forms tanpa bergantung pada *payment gateway* berbayar:
- **Checkout terkunci & anti-overselling:** Pengurangan/penahanan kuota dilakukan secara serial di dalam `LockService.getScriptLock()` + `SpreadsheetApp.flush()` sebelum melepas kunci.
- **Pembayaran QRIS Dinamis ShopeePay Merchant + kode unik:** Backend mengonversi string QRIS statis ShopeePay Merchant (`QRIS_STATIC_PAYLOAD` pada `ScriptProperties`) menjadi **EMVCo Dynamic QRIS** (`010212` + Tag `54` nominal eksak + Tag `63` CRC-16/CCITT-FALSE), ditambah `unique_code` (`Rp 1`–`Rp 999`) secara atomik sehingga tidak pernah ada dua pesanan `PENDING_PAYMENT` aktif dengan `expected_amount` yang sama.
- **Verifikasi pembayaran berbasis sumber primer (Email Bank + DKIM) & Manual Match:** Trigger latar belakang Google Apps Script (`GmailApp`) membaca email notifikasi dana masuk di Gmail bendahara, menyalin pesan mentahnya ke lapisan raw (`BANK_EMAILS`), memeriksa keaslian pengirim melalui header `Authentication-Results` (`dkim=pass`, RFC 6376), lalu mencocokkan nominal eksak terhadap pesanan aktif. Dilengkapi fitur *Manual Match Admin* (wajib alasan) untuk laporan harian non-realtime.
- **Autentikasi Admin Google OAuth:** Konsol bendahara (`admin.html`) diautentikasi via Google Identity Services dan diverifikasi server-side (`oauth2.googleapis.com/tokeninfo`) terhadap `GOOGLE_CLIENT_ID` dan `ADMIN_EMAILS`.
- **Arsitektur ringan & tata kelola data penuh:** Mengadopsi pemisahan logika murni (`Logic.gs`), 13 tabel ternormalisasi (3NF) di Google Sheets, caching katalog (`CacheService`), `AUDIT_LOG` untuk setiap intervensi admin, antarmuka retro pixel-art zine (`antislop-ui`), serta kepatuhan UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi (UU PDP).

### 1.3 Metrik Keberhasilan (Success Metrics)

| Kategori | Metrik Target | Target |
| :--- | :--- | :--- |
| **Integritas Stok** | Kejadian *overselling* (`total_held_qty > quota`) pada uji konkurensi | **0** |
| **Keunikan Tagihan** | Duplikasi `expected_amount` antar pesanan berstatus `PENDING_PAYMENT` | **0** |
| **Integritas Pembayaran** | Pesanan `PAID` tanpa mutasi `MATCHED` valid atau entri `AUDIT_LOG` manual | **0** |
| **Keamanan Email** | Email palsu (`dkim_pass = false`) yang lolos menjadi `MATCHED` | **0** |
| **Idempotensi Ingest** | Duplikasi `message_id` pada sheet `BANK_EMAILS` | **0** |
| **Performa Katalog** | Waktu muat katalog (cache hangat via `get_catalog_bundle`) | **<= 1,5 detik** |

---

## 2. Ruang Lingkup Produk

### 2.1 In-Scope (Di Dalam Ruang Lingkup)
- **Single-campaign deployment:** Satu instalasi aplikasi melayani satu influencer atau satu event (satu kampanye PO aktif).
- **Kanal pembayaran QRIS Dinamis ShopeePay Merchant:** Satu QRIS Merchant penerima milik admin/bendahara (`QRIS_STATIC_PAYLOAD`), dapat dipindai dari GoPay, DANA, OVO, SeaBank, maupun m-Banking lain dengan nominal unik otomatis terisi.
- **Produk multi-varian:** Produk mendukung kombinasi `size` (mis. S, M, L, XL) dan `color`, masing-masing dengan `sku`, `price`, dan `quota` independen.
- **Pengiriman datar & ambil di tempat:** Tarif ongkir datar berdasarkan zona (`Jabodetabek`, `Pulau Jawa`, `Luar Jawa`) serta opsi *pickup* di lokasi event (`flat_fee = 0`).
- **Guest checkout tanpa akun:** Pembeli memantau status pesanan melalui tautan pribadi (`order.html#order=<order_id>&token=<raw_token>`) dan dapat membatalkan sendiri pesanan selama statusnya `PENDING_PAYMENT`.
- **Pipeline email otomatis + fallback review bendahara:** Pencocokan otomatis 6 cabang (`MATCHED`, `LATE_PAYMENT`, `DUPLICATE_PAYMENT`, `UNMATCHED`, `REJECTED_SPOOF`, dan idempoten duplikat `message_id`) beserta antrean tinjauan manual bendahara.
- **Lifecycle pemenuhan pesanan & pelaporan:** Perubahan status produksi (`IN_PRODUCTION` -> `READY` -> `SHIPPED` + resi / `PICKED_UP` -> `COMPLETED` / `REFUNDED`), rekap ukuran vendor, rekonsiliasi keuangan, dan ekspor CSV.
- **Alat uji lokal (non-deploy):** Folder `simulator/` (Python) dan `tests/` (Node.js) khusus pengujian lokal dan dokumentasi paper.

### 2.2 Out-of-Scope (Di Luar Ruang Lingkup)
- Marketplace multi-seller atau banyak influencer dalam satu database.
- Integrasi *payment gateway* pihak ketiga (Midtrans, Xendit, dsb.).
- Perhitungan ongkir dinamis per kecamatan via API ekspedisi (mis. RajaOngkir).
- Refund otomatis via API bank (refund dilakukan manual di luar aplikasi lalu dicatat oleh bendahara di konsol admin).
- Notifikasi WhatsApp otomatis ke pembeli.

---

## 3. Persona & Hak Akses Aktor

### 3.1 Pembeli (Guest, Tanpa Akun)
- **Kebutuhan:** Melihat sisa kuota varian secara akurat, checkout cepat tanpa registrasi akun, memindai QRIS dengan nominal otomatis terisi, serta melacak status bayar, produksi, dan resi.
- **Batasan Akses:** Hanya dapat membaca katalog publik dan detail pesanannya sendiri (menggunakan pasangan `order_id` + `token` acak); tidak dapat melihat data pembeli lain, mutasi bank/merchant, maupun daftar seluruh pesanan.

### 3.2 Admin / Bendahara (Terautentikasi Google OAuth)
- **Kebutuhan:** Mengatur kampanye dan kuota varian, memastikan tidak ada dana yang terlewat atau ganda, menangani anomali transfer secara akuntabel, menginput resi/pickup, serta mengekspor rekap produksi untuk vendor konveksi dan laporan keuangan.
- **Batasan Akses:** Wajib terautentikasi menggunakan **Google OAuth (`id_token`)** yang diverifikasi server-side terhadap `GOOGLE_CLIENT_ID` dan allowlist `ADMIN_EMAILS` pada `ScriptProperties` (nol kredensial admin di Google Sheets). Seluruh aksi ubah data/intervensi manual wajib tercatat di `AUDIT_LOG`.

---

## 4. Alur Pengguna & Aturan Bisnis Inti

### 4.1 Alur Utama Pembeli (End-to-End)
1. Pembeli membuka `index.html`: frontend memanggil `get_catalog_bundle` (1 request gabungan, memanfaatkan cache `PUBLIC_CATALOG_V1` + `sessionStorage`).
2. Pembeli melihat status periode PO (`start_at` <= `now` <= `end_at`), detail produk, varian, dan sisa kuota `available` secara real-time.
3. Pembeli memilih varian & jumlah ke keranjang lokal, lalu menuju `checkout.html`.
4. Pembeli mengisi data diri (`full_name`, `whatsapp`, `email`), memilih zona pengiriman atau *pickup* di event (isi `address` wajib jika bukan *pickup*), dan mencentang **persetujuan eksplisit UU PDP (`consent_pdp = true`)**.
5. Pembeli mengirim pesanan (`create_order`):
   - Backend memvalidasi periode PO aktif, format WhatsApp (`08...`/`628...`), format email, dan `consent_pdp`.
   - Backend mengambil `LockService.getScriptLock().waitLock(10000)`.
   - Di dalam lock: membaca ulang `PRODUCT_VARIANTS`, `ORDERS`, `ORDER_ITEMS`, `SHIPPING_ZONES`, dan `SETTINGS` langsung dari Sheets (tanpa cache).
   - Menghitung `available` per varian dengan rumus:
     $$\text{available} = \text{quota} - \sum \text{qty}(\text{status} \in \{\text{PENDING\_PAYMENT}, \text{PAID}, \text{IN\_PRODUCTION}, \text{READY}, \text{SHIPPED}, \text{PICKED\_UP}, \text{COMPLETED}\})$$
   - Jika salah satu item melebihi `available`, sistem langsung menolak dengan kode `QUOTA_EXCEEDED`.
   - Menghitung ulang `subtotal` & `shipping_fee` murni di backend (tidak pernah mempercayai kalkulasi frontend).
   - Mengalokasikan `unique_code` terkecil (`1..999`) sehingga `expected_amount` tidak bentrok dengan pesanan `PENDING_PAYMENT` aktif lain:
     $$\text{expected\_amount} = \text{subtotal} + \text{shipping\_fee} + \text{unique\_code}$$
   - Jika seluruh 999 variasi untuk nominal dasar yang sama terpakai bersamaan, sistem menolak sementara (`UNIQUE_CODE_EXHAUSTED`) dan meminta pembeli mencoba kembali.
   - Membangkitkan payload **EMVCo Dynamic QRIS** dari `QRIS_STATIC_PAYLOAD` untuk nominal `expected_amount`.
   - Menerbitkan token akses acak 256-bit (64 hex), menyimpan hanya `SHA-256(token + TOKEN_PEPPER)` ke `ORDERS.token_hash`, menetapkan `expires_at = created_at + payment_window_minutes` (default **60 menit**).
   - Menulis baris `CUSTOMERS`, `ORDERS`, `ORDER_ITEMS`, memanggil `SpreadsheetApp.flush()`, menghapus cache `PUBLIC_CATALOG_V1`, lalu melepas lock di blok `finally`.
6. Browser mengarahkan pembeli ke `order.html#order=<order_id>&token=<raw_token>`, menampilkan **QRIS Dinamis ShopeePay Merchant**, rincian nominal + kode unik (`expected_amount`), *countdown* **60 menit**, tombol salin tautan pelacakan, dan tombol batalkan pesanan.
7. Pembeli memindai QRIS dan membayar nominal eksak `expected_amount` (atau membatalkan sendiri pesanan selama berstatus `PENDING_PAYMENT`).
8. Saat status berubah menjadi `PAID`, `EXPIRED`, atau `CANCELLED`, UI `order.html` langsung menghapus/menutup kanvas QR agar tidak dipindai ulang. Pembeli memantau progres hingga `SHIPPED` (dengan nomor resi) / `PICKED_UP` -> `COMPLETED`.

### 4.2 Diagram State Machine Pesanan

```mermaid
stateDiagram-v2
    [*] --> PENDING_PAYMENT
    PENDING_PAYMENT --> PAID: "Email mutasi cocok / manual match"
    PENDING_PAYMENT --> EXPIRED: "Lewat batas waktu bayar (60 menit)"
    PENDING_PAYMENT --> CANCELLED: "Dibatalkan pembeli"
    EXPIRED --> PAID: "Late payment disetujui bendahara"
    PAID --> IN_PRODUCTION: "PO ditutup / masuk produksi"
    IN_PRODUCTION --> READY: "Barang selesai diproduksi"
    READY --> SHIPPED: "Dikirim ekspedisi (isi resi)"
    READY --> PICKED_UP: "Diambil di booth event"
    SHIPPED --> COMPLETED: "Diterima pembeli"
    PICKED_UP --> COMPLETED: "Selesai serah terima"
    PAID --> REFUNDED: "Refund manual oleh bendahara"
```

**Aturan Validasi State Machine (`Logic.gs`):**
- Transisi di luar graf di atas **wajib ditolak** oleh `validateOrderTransition(oldStatus, newStatus)`.
- Status yang menahan kuota (`holds_quota = true` pada `ORDER_STATUS`): `PENDING_PAYMENT`, `PAID`, `IN_PRODUCTION`, `READY`, `SHIPPED`, `PICKED_UP`, `COMPLETED`.
- Status yang melepas kuota (`holds_quota = false`): `EXPIRED`, `CANCELLED`, `REFUNDED`.
- Khusus transisi `EXPIRED -> PAID` (persetujuan *late payment* oleh bendahara): sistem **wajib mengecek ulang ketersediaan kuota varian** di dalam `LockService` sebelum menyetujui, atau menolak jika kuota sudah terlanjur habis (sehingga bendahara melakukan refund manual).

### 4.3 Aturan Pencocokan Mutasi Email Bank (6 Cabang)

| # | Kondisi Email / Mutasi | Status di `BANK_MUTATIONS` | Dampak pada `ORDERS` | Tindak Lanjut |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `message_id` sudah ada di `BANK_EMAILS` | *(Diabaikan / Idempoten)* | Tidak ada | Tidak ditulis ulang |
| 2 | Gagal cek DKIM (`dkim_pass = false`) atau domain asing | `REJECTED_SPOOF` | Tidak ada | Dicatat sebagai anomali keamanan di `BANK_EMAILS` & `BANK_MUTATIONS` |
| 3 | DKIM valid, nominal = `expected_amount` tepat satu `PENDING_PAYMENT`, dan `txn_time <= expires_at` | `MATCHED` | Berubah menjadi `PAID`, isi `paid_at` | Invalidasi `PUBLIC_CATALOG_V1` bila perlu; tulis log sistem |
| 4 | DKIM valid, nominal cocok dengan pesanan berstatus `EXPIRED` | `LATE_PAYMENT` | Tetap `EXPIRED` | Masuk antrean tinjauan bendahara (approve jika kuota ada / refund manual) |
| 5 | DKIM valid, nominal cocok dengan pesanan yang sudah `PAID` (atau setelahnya) | `DUPLICATE_PAYMENT` | Tidak berubah | Masuk antrean tinjauan bendahara untuk refund manual |
| 6 | DKIM valid, nominal tidak cocok dengan pesanan mana pun | `UNMATCHED` | Tidak ada | Masuk antrean tinjauan bendahara untuk pencocokan manual (wajib alasan) atau refund |

---

## 5. Kebutuhan Fungsional (Functional Requirements)

### 5.1 Katalog & Etalase Publik
- **FR-01 (Muat Bundel Katalog Publik):** Sistem menyediakan endpoint `GET get_catalog_bundle` yang mengembalikan informasi kampanye aktif (`CAMPAIGN`), daftar produk aktif (`PRODUCTS`), daftar varian beserta sisa kuota aktual (`PRODUCT_VARIANTS`), dan daftar zona ongkir aktif (`SHIPPING_ZONES`) dalam satu respons JSON.
- **FR-02 (Penegakan Jendela Periode PO):** Frontend menampilkan status kampanye (*Akan Dibuka*, *Sedang Dibuka*, *PO Ditutup*) berdasarkan `start_at`, `end_at`, dan `CAMPAIGN.status`; tombol checkout dinonaktifkan di luar periode dan tetap ditolak di backend.
- **FR-03 (Keranjang Belanja Lokal):** Pembeli dapat menambah, mengubah jumlah, dan menghapus beberapa varian dalam satu pesanan sebelum checkout (keranjang tidak menahan kuota hingga submit checkout berhasil).

### 5.2 Checkout, QRIS Dinamis, Kuota & Manajemen Pesanan Pembeli
- **FR-04 (Checkout Atomik Anti-Overselling & QRIS Dinamis):** Endpoint `POST create_order` memproses validasi stok, alokasi `unique_code`, perhitungan harga server-side, pembangkitan **EMVCo Dynamic QRIS ShopeePay Merchant** (`010212` + Tag `54` + CRC-16 Tag `63`), penulisan `CUSTOMERS` + `ORDERS` + `ORDER_ITEMS`, `SpreadsheetApp.flush()`, dan invalidasi cache `PUBLIC_CATALOG_V1` seluruhnya di dalam satu `LockService.getScriptLock()`, dengan masa berlaku default **60 menit** (`SETTINGS.payment_window_minutes`).
- **FR-05 (Pengumpulan Consent & Validasi Input):** Sistem mewajibkan `consent_pdp === true` (mencatat timestamp `consent_at`), memvalidasi nomor WhatsApp Indonesia (`^(08|628)\d{8,12}$`), format email valid, serta mewajibkan `address` jika `SHIPPING_ZONES.pickup_flag = false`.
- **FR-06 (Penyalinan Harga Snapshot):** Sistem menyalin `PRODUCT_VARIANTS.price` saat checkout ke `ORDER_ITEMS.unit_price` dan menyimpan `line_total = qty * unit_price` agar perubahan harga master di masa depan tidak mengubah pesanan historis.
- **FR-07 (Pelacakan Pesanan Berbasis Token Acak):** Endpoint `POST get_order_status` menerima `{ order_id, token }` di body (bukan query string), memverifikasi `SHA-256(token + TOKEN_PEPPER)` secara *constant-time* terhadap `ORDERS.token_hash`, dan hanya mengembalikan detail pesanan milik pembeli tersebut (termasuk payload QRIS Dinamis hanya saat `PENDING_PAYMENT` dan belum kedaluwarsa, progres produksi, dan informasi `SHIPMENTS`).
- **FR-08 (Pembatalan Mandiri oleh Pembeli):** Endpoint `POST cancel_order` memungkinkan pembeli (dengan `order_id` + `token` valid) membatalkan pesanannya sendiri **hanya** jika status saat ini `PENDING_PAYMENT`, mengubah status menjadi `CANCELLED`, mencatat `AUDIT_LOG`, dan langsung menghapus cache `PUBLIC_CATALOG_V1` agar kuota kembali tersedia.

### 5.3 Pipeline Email Bank & Rekonsiliasi Otomatis
- **FR-09 (Ingest Email Raw Layer `syncBankEmails`):** Trigger berkala (tiap 5 menit) dan tombol manual admin memanggil `GmailApp.search()` menggunakan query sempit (`BANK_EMAIL_QUERY` / `label:po-bank`), memfilter duplikat `message_id`, memeriksa header `Authentication-Results` (`dkim=pass` & domain resmi sesuai RFC 6376), lalu menyimpan pesan mentah ke `BANK_EMAILS` secara *batch*.
- **FR-10 (Dukungan Mode Pengujian Terisolasi):** Sistem mendukung flag `ALLOW_TEST_SENDER` pada `ScriptProperties` (default `false` di produksi) agar email uji dari `simulator/send_bank_email.py` dapat diproses di lingkungan testing dengan penanda eksplisit `BANK_EMAILS.is_test = true`.
- **FR-11 (Parsing & Pencocokan Mutasi `parseBankEmail` & `matchBankMutation`):** Fungsi murni di `Logic.gs` mengekstrak `amount`, `txn_time`, dan `sender_name` dari `raw_body`, lalu menjalankan logika pencocokan 6 cabang dan menulis hasilnya ke `BANK_MUTATIONS` serta memperbarui `ORDERS` yang cocok secara *batch*.
- **FR-12 (Pelepasan Kuota Kedaluwarsa `expirePendingOrders`):** Trigger berkala (tiap 10 menit) mencari pesanan `PENDING_PAYMENT` dengan `expires_at < now`, mengubah statusnya menjadi `EXPIRED`, mencatat entri `AUDIT_LOG` dengan aktor `SYSTEM_EXPIRY`, dan menginvalidasi cache `PUBLIC_CATALOG_V1`.

### 5.4 Konsol Admin / Bendahara
- **FR-13 (Autentikasi Admin Google OAuth Fail-Closed):** Seluruh endpoint admin memverifikasi Google `id_token` dari POST JSON body ke `oauth2.googleapis.com/tokeninfo`, memastikan `aud === GOOGLE_CLIENT_ID`, `email_verified === true`, serta keanggotaan email pada `ADMIN_EMAILS` di `ScriptProperties`; akses tanpa otorisasi ditolak (`401`/`403`).
- **FR-14 (Manajemen Kampanye & Master Data):** Admin dapat mengubah profil `CAMPAIGN` (judul, periode `start_at`/`end_at`, info merchant QRIS, status), serta mengelola CRUD `PRODUCTS`, `PRODUCT_VARIANTS` (termasuk tambah/ubah `quota` dengan validasi `quota >= total_held_qty`), dan `SHIPPING_ZONES`. Setiap perubahan langsung menginvalidasi `PUBLIC_CATALOG_V1` dan tercatat di `AUDIT_LOG`.
- **FR-15 (Sinkronisasi Email Manual & Antrean Tinjauan Anomali):** Admin dapat menekan tombol **"Sinkronkan Email"** (`admin_sync_emails`), melihat seluruh baris `BANK_EMAILS` & `BANK_MUTATIONS` (terfilter `LATE_PAYMENT`, `DUPLICATE_PAYMENT`, `UNMATCHED`, `REJECTED_SPOOF`), dan menautkan mutasi ke pesanan secara manual (`admin_manual_match`) atau mengonfirmasi pembayaran `PENDING_PAYMENT` dengan **kolom `reason` wajib diisi**.
- **FR-16 (Manajemen Produksi, Pengiriman & Refund Manual):** Admin dapat memperbarui status pesanan secara tunggal maupun massal sesuai diagram state (`PAID -> IN_PRODUCTION -> READY -> SHIPPED` dengan input `courier` + `tracking_no` ke `SHIPMENTS`, atau `READY -> PICKED_UP` dengan `picked_up_at`, `-> COMPLETED`, dan `PAID -> REFUNDED` disertai alasan refund manual).
- **FR-17 (Pelaporan & Ekspor CSV):** Admin dapat melihat dan mengekspor ke CSV (dengan sanitasi anti-CSV formula injection):
  1. **Rekap Produksi per Varian/Ukuran** (agregasi `qty` pesanan berstatus `PAID` ke atas per `product`, `size`, `color` untuk vendor konveksi).
  2. **Laporan Rekonsiliasi Keuangan** (perbandingan total `BANK_MUTATIONS.MATCHED` vs total `ORDERS.PAID`, rincian subtotal barang, ongkir, total kode unik, serta daftar anomali `LATE_PAYMENT`/`DUPLICATE_PAYMENT`/`UNMATCHED`).
- **FR-18 (Penampil Jejak Audit `AUDIT_LOG`):** Admin dapat menelusuri riwayat perubahan data dan intervensi manual (terpaginasi, urut terbaru, lengkap dengan aktor, aksi, entitas, nilai lama, nilai baru, alasan, dan waktu).

---

## 6. Kebutuhan Non-Fungsional (Non-Functional Requirements)

### 6.1 Performa & Efisiensi Google Apps Script
- **NFR-01 (Cache Katalog RAM):** Data bundel katalog disimpan di `CacheService.getScriptCache()` dengan key `PUBLIC_CATALOG_V1` (ukuran target 5–15 KB, wajib selalu jauh di bawah batas 100 KB per key Apps Script).
- **NFR-02 (Zero I/O in Loops):** Dilarang memanggil `getValue()`, `setValue()`, atau `appendRow()` di dalam perulangan `for`. Seluruh operasi baca memakai satu `getDataRange().getValues()` per sheet dan operasi tulis multi-baris memakai satu `setValues()`.
- **NFR-03 (Isolasi Jalur Pembeli vs Jalur Gmail):** Endpoint publik/pembeli (`get_catalog_bundle`, `create_order`, `get_order_status`, `cancel_order`) **tidak boleh** memanggil `GmailApp`.
- **NFR-04 (Kepatuhan Kuota Apps Script):** Setiap eksekusi trigger (`syncBankEmails`, `expirePendingOrders`) dirancang selesai jauh di bawah batas 6 menit/eksekusi dan menjaga konsumsi harian di bawah 90 menit/hari (batas akun Gmail konsumen), dengan jumlah trigger terpasang <= 20.
- **NFR-05 (Frontend Ringan, SWR Cache & Antislop UI):** Frontend memakai Vanilla HTML/CSS/JS bergaya retro pixel-art zine (`antislop-ui`) dengan rasio kontras terukur WCAG AA, desain responsif 3-state, `sessionStorage` untuk tampilan awal cepat (*stale-while-revalidate*) pada katalog, dan *lazy-load* per tab pada konsol `admin.html`.

### 6.2 Keamanan & Privasi Data (UU PDP No. 27 Tahun 2022)
- **NFR-06 (Transport Aman & CORS-Safe):** Seluruh endpoint terautentikasi/sensitif dikirim melalui `HTTP POST` dengan header `Content-Type: text/plain;charset=utf-8` dan payload JSON di body; **nol token** di URL query string (`?token=...` wajib ditolak).
- **NFR-07 (Hashing Token & Penyimpanan Rahasia):** Token pelacakan pesanan pembeli hanya dikirim sekali saat checkout dan disimpan sebagai hash SHA-256 (`token_hash`) dengan `TOKEN_PEPPER` dari `ScriptProperties`. Seluruh rahasia (`GOOGLE_CLIENT_ID`, `ADMIN_EMAILS`, `TOKEN_PEPPER`, `QRIS_STATIC_PAYLOAD`, `ALLOWED_EMAIL_DOMAINS`, `ALLOW_TEST_SENDER`) disimpan di `ScriptProperties`, tidak pernah di sel Google Sheets maupun kode frontend.
- **NFR-08 (Verifikasi DKIM & Anti-Spoofing):** Setiap email mutasi yang masuk wajib lolos validasi `dkim=pass` dan kecocokan domain penanda tangan resmi (`header.d`) pada header `Authentication-Results` sebelum dipertimbangkan untuk pencocokan.
- **NFR-09 (Minimalisasi Data & Sanitasi Input):** Hanya mengumpulkan data pribadi yang relevan untuk transaksi/pengiriman (`full_name`, `whatsapp`, `email`, `address` opsional saat *pickup*), disertai konsen eksplisit (`consent_pdp`, `consent_at`). Seluruh input teks dari pengguna disanitasi terhadap *spreadsheet formula injection* (`=`, `+`, `-`, `@`) dan *XSS* saat render DOM.

### 6.3 Reliabilitas & Pengujian
- **NFR-10 (Pemisahan Pure Logic):** Seluruh logika kritis (perhitungan stok, alokasi kode unik, pembangkitan EMVCo QRIS CRC-16, validasi transisi status, parser email bank, matcher 6 cabang, perhitungan harga) berada di `apps-script/Logic.gs` tanpa dependensi runtime GAS sehingga dapat dijalankan 100% deterministik via `node tests/logic.test.js`.
- **NFR-11 (Integritas Raw Evidence):** Baris pada `BANK_EMAILS` dan `AUDIT_LOG` bersifat *append-only* (tidak pernah dihapus oleh aplikasi) untuk menjamin *re-parsability* dan *auditability*.
- **NFR-12 (Pemisahan Artefak Uji Lokal):** Folder `simulator/` dan `tests/` tidak pernah ikut dideploy ke Google Apps Script maupun hosting frontend statis.

---

## 7. Rancangan Arsitektur, Data & Antarmuka API

### 7.1 Arsitektur Sistem & Pipeline Email

```mermaid
sequenceDiagram
    participant TR as "Trigger 5 Menit"
    participant AS as "Apps Script (MailIngest & Reconcile)"
    participant GM as "Gmail Bendahara"
    participant SH as "Google Sheets (13 Tab)"

    TR->>AS: "syncBankEmails()"
    AS->>GM: "search(query sempit pengirim + belum diproses)"
    GM-->>AS: "Daftar GmailMessage baru"
    AS->>AS: "Cek Message-ID (dedupe) & header Authentication-Results (DKIM)"
    AS->>SH: "Batch tulis raw email ke BANK_EMAILS"
    AS->>AS: "parseBankEmail() -> amount, txn_time, sender_name"
    AS->>SH: "Baca ORDERS PENDING_PAYMENT & cocokkan expected_amount"
    alt "Nominal cocok & DKIM valid"
        AS->>SH: "Update ORDERS -> PAID + tulis BANK_MUTATIONS + flush()"
    else "Anomali (LATE / DUPLICATE / UNMATCHED / SPOOF)"
        AS->>SH: "Catat status anomali di BANK_MUTATIONS untuk review bendahara"
    end
```

### 7.2 Ringkasan Skema 13 Sheet Google Sheets (Hasil Normalisasi 3NF)

| Kelompok | Nama Sheet | Primary Key | Kolom Inti | Aturan Integritas Utama |
| :--- | :--- | :--- | :--- | :--- |
| **Master & Ref** | `CAMPAIGN` | `campaign_id` | `title`, `start_at`, `end_at`, `bank_name`, `account_no`, `account_holder`, `status` | 1 kampanye aktif per instalasi (ShopeePay Merchant QRIS) |
| **Master & Ref** | `PRODUCTS` | `product_id` | `campaign_id`, `name`, `description`, `image_url`, `is_active` | FK -> `CAMPAIGN` |
| **Master & Ref** | `PRODUCT_VARIANTS` | `variant_id` | `product_id`, `sku`, `size`, `color`, `price`, `quota` | FK -> `PRODUCTS`; `sku` unik; `quota >= held_qty` |
| **Master & Ref** | `SHIPPING_ZONES` | `zone_id` | `zone_name`, `pickup_flag`, `flat_fee`, `is_active` | `pickup_flag = true` -> `flat_fee = 0` |
| **Master & Ref** | `ORDER_STATUS` | `code` | `label`, `sort_order`, `holds_quota` | Reference table 10 status resmi |
| **Master & Ref** | `SETTINGS` | `key` | `value` | Pengaturan non-rahasia (`payment_window_minutes = 60`, `unique_code_min = 1`, `unique_code_max = 999`) |
| **Transaksi** | `CUSTOMERS` | `customer_id` | `full_name`, `whatsapp`, `email`, `address`, `consent_pdp`, `consent_at` | `consent_pdp = true` wajib saat checkout |
| **Transaksi** | `ORDERS` | `order_id` | `customer_id`, `zone_id`, `subtotal`, `shipping_fee`, `unique_code`, `expected_amount`, `status`, `token_hash`, `created_at`, `expires_at`, `paid_at` | `expected_amount` unik antar `PENDING_PAYMENT`; `expected_amount = subtotal + shipping_fee + unique_code` |
| **Transaksi** | `ORDER_ITEMS` | `order_item_id` | `order_id`, `variant_id`, `qty`, `unit_price`, `line_total` | FK -> `ORDERS` & `PRODUCT_VARIANTS`; `qty >= 1`; minimal 1 item/order |
| **Transaksi** | `SHIPMENTS` | `shipment_id` | `order_id`, `fulfillment_method`, `courier`, `tracking_no`, `shipped_at`, `picked_up_at` | FK -> `ORDERS`; `tracking_no` wajib jika `SHIPPED` |
| **Email & Audit** | `BANK_EMAILS` | `email_row_id` | `message_id`, `received_at`, `from_header`, `subject`, `raw_body`, `auth_results`, `dkim_pass`, `is_test`, `processed` | `message_id` unik; *append-only raw layer* |
| **Email & Audit** | `BANK_MUTATIONS` | `mutation_id` | `email_row_id`, `amount`, `txn_time`, `sender_name`, `match_status`, `order_id`, `matched_by`, `note` | FK -> `BANK_EMAILS`; `dkim_pass = false` tidak boleh `MATCHED` |
| **Email & Audit** | `AUDIT_LOG` | `audit_id` | `actor`, `action`, `entity`, `entity_id`, `old_value`, `new_value`, `reason`, `created_at` | *Append-only*; wajib terisi untuk semua aksi admin & `SYSTEM_EXPIRY` |

### 7.3 Kontrak Endpoint API (`Code.gs`)

| Method | Action | Aktor | Ringkasan Payload | Output Utama |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `get_catalog_bundle` | Publik | *(tanpa parameter sensitif)* | `{ campaign, products, variants_with_available, shipping_zones }` (cached) |
| `POST` | `create_order` | Guest | `{ customer, zone_id, items: [{ variant_id, qty }], consent_pdp }` | `{ order_id, token, expected_amount, subtotal, shipping_fee, unique_code, expires_at, qris, campaign_payment }` |
| `POST` | `get_order_status` | Guest | `{ order_id, token }` | `{ order, items, shipment, qris, campaign_payment }` (QRIS hanya saat `PENDING_PAYMENT`) |
| `POST` | `cancel_order` | Guest | `{ order_id, token }` | `{ status: 'ok', order_status: 'CANCELLED' }` |
| `POST` | `admin_dashboard_summary` | Admin | `{ id_token }` | Metrik ringkas PO, jumlah antrean anomali, total pemasukan |
| `POST` | `admin_save_campaign` | Admin | `{ id_token, campaign }` | Update profil/periode/info QRIS kampanye + invalidasi cache |
| `POST` | `admin_save_product_variant` | Admin | `{ id_token, mode, data }` | CRUD produk, varian, kuota, atau zona ongkir + invalidasi cache |
| `POST` | `admin_list_orders` | Admin | `{ id_token, filters }` | Daftar pesanan + item + status fulfillment |
| `POST` | `admin_sync_emails` | Admin | `{ id_token }` | Memicu `syncBankEmails()` manual & mengembalikan ringkasan hasil |
| `POST` | `admin_list_mutations` | Admin | `{ id_token, status_filter }` | Daftar `BANK_MUTATIONS` + pratinjau `BANK_EMAILS` |
| `POST` | `admin_manual_match` | Admin | `{ id_token, mutation_id, order_id, reason }` | Mencocokkan manual (`UNMATCHED`/`LATE_PAYMENT`) + cek kuota + `AUDIT_LOG` |
| `POST` | `admin_update_fulfillment` | Admin | `{ id_token, order_id, next_status, shipment?, reason }` | Update state produksi/resi/pickup/refund/manual-paid + `AUDIT_LOG` |
| `POST` | `admin_get_reports` | Admin | `{ id_token, report_type }` | Data rekap produksi per ukuran, rekonsiliasi keuangan, & audit kualitas data |
| `POST` | `admin_audit_logs` | Admin | `{ id_token, limit, offset }` | Daftar terpaginasi `AUDIT_LOG` |

### 7.4 Halaman Antarmuka (Frontend Statis, Retro Pixel Zine)
1. **`index.html` (Etalase Katalog & Keranjang):** Banner periode PO, kartu produk berbingkai jendela retro + pemilih varian (menampilkan sisa kuota real-time dan status *Habis* bila `available = 0`), serta ringkasan keranjang menuju checkout.
2. **`checkout.html` (Form Pemesanan & Ongkir):** Ringkasan keranjang, form data pembeli, pemilih zona pengiriman / *Ambil di Event (Rp 0)* (menyembunyikan input alamat saat *pickup*), kotak persetujuan UU PDP wajib centang, dan tombol konfirmasi checkout.
3. **`order.html` (Instruksi QRIS Dinamis & Pelacakan Pesanan):** Membaca `#order=...&token=...` (dan menyediakan form manual `order_id` + `token` via POST bila dibuka tanpa fragment), menampilkan **QRIS Dinamis ShopeePay Merchant**, rincian subtotal + ongkir + kode unik, *countdown* **60 menit**, tombol salin tautan & **Batalkan Pesanan** (khusus `PENDING_PAYMENT`), penutupan QR otomatis saat `PAID`/`EXPIRED`/`CANCELLED`, timeline status produksi, serta kurir & nomor resi.
4. **`admin.html` (Konsol Admin / Bendahara):** Autentikasi **Sign in with Google** (`gsi/client`), navigasi tab responsif dengan *lazy-loading* per tab:
   - Tab *Email Bank & Rekonsiliasi* (tombol *Sinkronkan Email*, tabel anomali `LATE_PAYMENT`/`DUPLICATE_PAYMENT`/`UNMATCHED`/`REJECTED_SPOOF`, aksi *Cocokkan Manual* dengan input alasan wajib).
   - Tab *Pesanan & Fulfillment* (filter status, konfirmasi bayar manual wajib alasan jika laporan email harian belum masuk, update produksi, input resi / tandai pickup, catat refund manual).
   - Tab *Katalog, Kuota & Kampanye* (edit kampanye, produk, varian, kuota, zona ongkir).
   - Tab *Laporan & CSV* (rekap ukuran untuk vendor konveksi, tabel rekonsiliasi uang masuk vs pesanan `PAID`, pemeriksa 10 aturan kualitas data, tombol ekspor CSV).
   - Tab *Audit Log* (riwayat terpaginasi seluruh intervensi).

---

## 8. Aturan Kualitas Data & Kriteria Penerimaan (Acceptance Criteria)

### 8.1 Sepuluh Aturan Kualitas Data (DAMA-DMBOK Ch. 13)

| ID | Aturan Kualitas Data | Dimensi | Mekanisme Penegakan |
| :--- | :--- | :--- | :--- |
| **DQ-01** | Tidak ada dua pesanan `PENDING_PAYMENT` dengan `expected_amount` sama | Uniqueness | Alokasi `unique_code` dalam `LockService` |
| **DQ-02** | Total `qty` tertahan & terjual per varian tidak melebihi `quota` | Validity | Cek `available` serial + `flush()` dalam lock |
| **DQ-03** | `expected_amount === subtotal + shipping_fee + unique_code` | Accuracy | Kalkulasi murni di backend (`Logic.gs`) |
| **DQ-04** | Setiap `ORDER_ITEMS` merujuk `order_id` & `variant_id` valid | Referential Integrity | Validasi ID sebelum penulisan transaksi |
| **DQ-05** | Setiap pesanan di `ORDERS` memiliki minimal 1 baris di `ORDER_ITEMS` | Completeness | Validasi `items.length >= 1` pada `create_order` |
| **DQ-06** | Setiap pesanan `PAID` memiliki tepat 1 mutasi `MATCHED` atau 1 entri `AUDIT_LOG` manual | Completeness | Penegakan jalur perubahan status `PAID` |
| **DQ-07** | Satu `message_id` hanya muncul maksimal 1 kali di `BANK_EMAILS` | Uniqueness | Deduplikasi `message_id` di `MailIngest.gs` |
| **DQ-08** | Email dengan `dkim_pass = false` tidak pernah menghasilkan mutasi `MATCHED` | Validity | Gerbang DKIM sebelum `matchBankMutation()` |
| **DQ-09** | Seluruh transisi status mematuhi diagram state machine | Validity | Guard `validateOrderTransition()` di `Logic.gs` |
| **DQ-10** | Nomor WhatsApp berformat `08...`/`628...` dan email berformat valid | Validity | Validasi regex di backend & frontend |

### 8.2 Skenario Uji Penerimaan Wajib (Acceptance Criteria)
- **AC-01 (Anti-Overselling Race Condition):** Stok varian tersisa `1`; 2 request checkout paralel disimulasikan -> tepat 1 berhasil (`PENDING_PAYMENT`) dan 1 ditolak (`QUOTA_EXCEEDED`), sisa `available = 0`.
- **AC-02 (Keunikan Kode Unik):** 2 pembeli checkout keranjang bernominal dasar sama bersamaan -> keduanya mendapat `unique_code` berbeda (`1` dan `2`) sehingga `expected_amount` unik.
- **AC-03 (Batas 999 Kode Unik):** Saat seluruh 999 variasi nominal dasar sedang `PENDING_PAYMENT`, checkout ke-1000 ditolak bersih (`UNIQUE_CODE_EXHAUSTED`).
- **AC-04 (Checkout di Luar Periode PO):** Request saat `now < start_at` atau `now > end_at` ditolak oleh backend.
- **AC-05 (Consent & Validasi PII):** Checkout tanpa `consent_pdp = true`, WA tidak valid, atau alamat kosong untuk pengiriman non-pickup ditolak backend.
- **AC-06 (Integritas Harga Snapshot):** Admin mengubah harga varian setelah Pembeli A checkout -> nilai tagihan Pembeli A pada `ORDER_ITEMS` & `ORDERS` tetap memakai harga saat checkout.
- **AC-07 (Anti-IDOR Pelacakan):** Request `get_order_status` dengan `order_id` valid tetapi `token` salah/kosong atau dikirim via URL query string ditolak (`401`/`403`).
- **AC-08 (Pembatalan Mandiri & Pelepasan Kuota):** Pembeli membatalkan pesanan `PENDING_PAYMENT` -> status jadi `CANCELLED` dan kuota langsung bertambah kembali di `get_catalog_bundle`. Pembatalan pada pesanan `PAID` ditolak.
- **AC-09 (Auto-Match Normal & Dynamic QRIS):** QRIS Dinamis memiliki Tag `54` = `expected_amount` dan CRC-16 valid; email mutasi valid (DKIM pass) dengan nominal = `expected_amount` masuk sebelum batas waktu 60 menit -> tersimpan di `BANK_EMAILS`, `BANK_MUTATIONS.match_status = MATCHED`, dan `ORDERS.status = PAID`.
- **AC-10 (Idempotensi Email):** Trigger dijalankan 2 kali pada email dengan `message_id` sama -> tidak ada baris ganda di `BANK_EMAILS` maupun `BANK_MUTATIONS`.
- **AC-11 (Anti-Spoofing DKIM):** Email dengan `dkim=fail` atau domain pengirim tidak resmi masuk -> dicatat di `BANK_EMAILS` (`dkim_pass = false`), `BANK_MUTATIONS` (`REJECTED_SPOOF`), pesanan tetap `PENDING_PAYMENT`.
- **AC-12 (Expiry 60 Menit & Pelepasan Kuota):** Pesanan melewati `expires_at` -> `expirePendingOrders()` mengubah status menjadi `EXPIRED`, mencatat `AUDIT_LOG` (`SYSTEM_EXPIRY`), dan melepaskan kuota.
- **AC-13 (Late Payment Handling):** Mutasi masuk setelah pesanan `EXPIRED` -> berstatus `LATE_PAYMENT` (tidak auto-`PAID`), masuk antrean admin; persetujuan admin mengecek ulang kuota dan mencatat `AUDIT_LOG`.
- **AC-14 (Duplicate Payment & Unmatched):** Transfer kedua ke pesanan `PAID` tercatat `DUPLICATE_PAYMENT`; transfer dengan nominal salah tercatat `UNMATCHED` tanpa mengubah pesanan.
- **AC-15 (Transisi State & Fulfillment):** Melompat dari `PENDING_PAYMENT` langsung ke `SHIPPED` ditolak; alur sah `PAID -> IN_PRODUCTION -> READY -> SHIPPED` (dengan resi) dan `READY -> PICKED_UP` berhasil dan tampil di `order.html`.
- **AC-16 (Ekspor CSV Aman):** Ekspor CSV rekap produksi & rekonsiliasi keuangan menampilkan angka akurat dan meng-escape karakter awal `=`, `+`, `-`, `@`.

---

## 9. Risiko Teknis, Asumsi & Mitigasi

| Risiko | Dampak | Mitigasi |
| :--- | :--- | :--- |
| **Email laporan ShopeePay Merchant tidak real-time (harian):** Laporan mutasi ShopeePay Merchant dikirim berkala harian, bukan instan per detik. | Pembeli yang membayar via QRIS belum langsung berstatus `PAID` dalam hitungan menit bila menunggu email harian. | 1) Di tahap uji lokal & paper, pipeline Gmail + DKIM diuji menggunakan `simulator/send_bank_email.py` (`ALLOW_TEST_SENDER = true`, `is_test = true`). 2) Di operasional nyata, bendahara dapat langsung melakukan verifikasi via **Manual Match / Konfirmasi Bayar Admin** (wajib alasan, tercatat di `AUDIT_LOG`), serta batas `payment_window_minutes = 60` menjaga kuota tetap aman hingga direkonsiliasi. |
| **Keterbatasan QRIS Statis ke Dinamis (tanpa API Payment Gateway):** E-wallet pengirim tidak mengecek status lunas ke server sebelum PIN jika ada screenshot QR lama. | Seseorang berpotensi memindai ulang screenshot QR yang sudah `PAID` atau `EXPIRED`. | UI `order.html` langsung menghapus kanvas QR saat `PAID`/`EXPIRED`/`CANCELLED`, dan backend mengklasifikasikan transfer ulang tersebut sebagai `DUPLICATE_PAYMENT` atau `LATE_PAYMENT` untuk ditangani bendahara. |
| **Perubahan format teks email mutasi:** Pengirim dapat mengubah template email sewaktu-waktu. | Regex parser gagal mengekstrak nominal. | Seluruh pesan asli disimpan utuh di raw layer `BANK_EMAILS` sehingga dapat di-parse ulang setelah regex diperbarui tanpa kehilangan bukti. |
| **Batas kuota Google Apps Script:** Eksekusi maks 6 menit/run, total trigger 90 menit/hari (Gmail konsumen), cache maks 100 KB/key. | Kegagalan trigger jika memindai seluruh inbox atau katalog melebihi 100 KB. | Query `GmailApp.search()` dibatasi ketat, seluruh baca/tulis Sheets dilakukan *batch*, dan ukuran cache katalog dijaga ~5–15 KB (1 kampanye). |
| **Risiko privasi akses Gmail pribadi:** Skrip `GmailApp` memiliki izin membaca kotak masuk akun pemiliknya. | Kebocoran/ketidaknyamanan privasi akun pribadi. | Rekomendasikan akun Gmail terpisah khusus panitia/bendahara PO dengan filter otomatis label `po-bank`. |

---

## 10. Rencana Implementasi Bertahap (Milestones)

| Fase | Deliverables Utama | Kriteria Selesai |
| :--- | :--- | :--- |
| **M1 (Fondasi Data & Pure Logic)** | `Setup.gs` (13 sheet + seed Official Merch) dan `Logic.gs` (stok, kode unik, EMVCo QRIS, parser, matcher 6 cabang, state machine, sanitasi) | Skema 13 sheet terbentuk bersih & seluruh fungsi murni siap diuji di Node.js |
| **M2 (Unit Test Otomatis)** | `tests/logic.test.js` mencakup race condition stok=1, kode unik, QRIS CRC-16, DKIM/parser, matcher 6 cabang, transisi status | 100% test unit lokal lulus (`0 Failed`) |
| **M3 (Layanan Inti & Performa)** | `Auth.gs` (Google OAuth + hash token), `AuditLog.gs`, `Catalog.gs` (`PUBLIC_CATALOG_V1`), `Orders.gs` (`LockService` + `flush()` + QRIS 60m) | Checkout atomik & bundel katalog cepat terverifikasi |
| **M4 (Ingest Email & Rekonsiliasi)** | `MailIngest.gs` (Gmail + DKIM + raw layer), `Reconcile.gs` (matcher + `expirePendingOrders` + manual match) | Pipeline 6 cabang & job expiry 60m teruji end-to-end |
| **M5 (Fulfillment, Laporan & Router)** | `Fulfillment.gs`, `Reports.gs`, `Code.gs`, `Tests.gs` | Seluruh kontrak API `GET`/`POST` selesai dan lulus self-test |
| **M6 (Antarmuka Pembeli)** | `frontend/index.html`, `checkout.html`, `order.html` + `css/` & `js/` (`antislop-ui` retro pixel zine) | Alur penuh pembeli (katalog -> checkout -> QRIS -> lacak -> batal) berjalan mulus |
| **M7 (Konsol Admin / Bendahara)** | `frontend/admin.html` + `js/admin.js` (Google OAuth, lazy-load tab, review anomali, resi, CSV, audit log) | Seluruh operasi bendahara & ekspor CSV terverifikasi |
| **M8 (Simulator Lokal, Test E2E & Panduan)** | `tests/integration.test.js` (`AC-01`..`AC-16`, `DQ-01`..`DQ-10`), `simulator/send_bank_email.py`, `seed_orders.py`, `README.md`, `netlify.toml` | Seluruh test lulus, verifikasi klik-tuntas browser (`R-35`) bersih, & Delivery Gate PASS |
