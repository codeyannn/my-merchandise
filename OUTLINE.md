# Outline Proyek: Aplikasi Pre-Order Merchandise Berbasis Verifikasi Email Bank

**Mata kuliah:** Data Management (IK446)
**Output:** Paper + Aplikasi
**Status:** Outline (belum masuk tahap implementasi)
**Terakhir diperbarui:** 18 November 2026

---

## 1. Ringkasan Proyek

Aplikasi pre-order (PO) merchandise untuk satu influencer atau satu event. Selama ini banyak penyelenggara PO memakai Google Forms lalu meminta pembeli mengunggah screenshot bukti transfer. Pola itu menimbulkan tiga masalah data sekaligus: bukti screenshot mudah dipalsukan atau diedit, kuota varian sering kebobolan saat dua pembeli checkout bersamaan (overselling), dan bendahara harus menyalin mutasi serta merekap ukuran pesanan ke spreadsheet secara manual.

Aplikasi ini mengganti alur tersebut tanpa payment gateway berbayar. Pembeli checkout dan mendapat nominal tagihan dengan kode unik (1 sampai 999 rupiah), lalu mentransfer ke rekening SeaBank milik bendahara. Sistem membaca email notifikasi dana masuk di Gmail bendahara secara berkala, menyalin pesan mentahnya ke Google Sheets, memverifikasi keaslian pengirim lewat header DKIM, lalu mencocokkan nominalnya dengan pesanan yang masih menunggu pembayaran.

Fokus utamanya ada di tiga hal:

1. **Struktur data** yang memisahkan katalog varian, header pesanan, item ukuran, lapisan mentah email bank, dan hasil pencocokan mutasi.
2. **Otomatisasi** alokasi kode unik, penguncian kuota anti-overselling, pembacaan email masuk di latar belakang, dan pelepasan kuota pesanan kedaluwarsa.
3. **Tata kelola** berupa validasi kualitas data, jejak audit untuk setiap intervensi manual bendahara, serta persetujuan (consent) dan minimalisasi data pribadi pembeli.

### Stack

Mengikuti arsitektur `DonasiAlumniApp` yang memisahkan logika domain murni agar cepat diuji di luar Apps Script:

| Lapisan | Teknologi | Peran | Ruang Lingkup |
|---|---|---|---|
| Penyimpanan | Google Sheets | Database relasional sederhana (master, transaksi, raw email, audit) | Deploy |
| Logika / API | Google Apps Script | Router HTTP, penguncian transaksi, cache katalog, trigger email & expiry | Deploy |
| Presentasi | HTML + CSS + JavaScript statis | Antarmuka pembeli (katalog, checkout, status pesanan) dan konsol admin/bendahara | Deploy |
| Pembayaran | Transfer bank + Gmail (`GmailApp`) | Penerimaan dana nyata ke rekening bendahara tanpa potongan biaya gateway | Deploy |
| Simulator | Python | Pengirim email uji berformat mutasi bank ke Gmail uji dan generator data demo | Lokal saja |
| Pengujian | JavaScript (Node.js) | Unit test untuk `Logic.gs` (race condition stok, kode unik, parser, matcher) | Lokal saja |

Folder `simulator/` dan `tests/` hanya dijalankan di komputer lokal untuk pengetesan dan pengumpulan bukti pengujian paper, dan tidak ikut dideploy ke lingkungan produksi.

---

## 2. Ruang Lingkup

### 2.1 Asumsi domain

- Satu instalasi aplikasi melayani satu influencer atau satu event (satu katalog kampanye PO).
- Rekening penerima hanya satu rekening bank milik admin/bendahara (dalam skenario ini SeaBank).
- Pembayaran menggunakan transfer langsung dengan tambahan kode unik 1 sampai 999 rupiah.
- Produk dapat memiliki beberapa varian (misalnya ukuran S, M, L, XL dan warna), masing-masing dengan kuota PO sendiri.
- Pembeli bisa memilih pengiriman berbayar berdasarkan zona datar (`Jabodetabek`, `Pulau Jawa`, `Luar Jawa`) atau mengambil barang langsung di lokasi event (ongkir Rp0).
- Pembeli tidak perlu membuat akun (guest checkout) dan memantau status pesanan lewat tautan unik berisi `order_id` serta token acak.

### 2.2 Di luar ruang lingkup

- Marketplace multi-seller atau banyak influencer dalam satu database.
- Integrasi payment gateway (Midtrans, Xendit, atau sejenisnya).
- Perhitungan ongkir dinamis per kecamatan lewat API ekspedisi (seperti RajaOngkir).
- Pengembalian dana (refund) otomatis lewat API bank; jika terjadi pembatalan setelah bayar atau transfer ganda, refund dilakukan manual di luar aplikasi lalu dicatat oleh bendahara.
- Pengiriman notifikasi WhatsApp otomatis ke pembeli.

### 2.3 Aktor

**Pembeli (Guest)**
- Melihat katalog merchandise, varian, harga, periode PO, dan sisa kuota yang masih tersedia.
- Melakukan checkout, memilih metode pengiriman atau ambil di event, lalu mendapat nominal unik beserta batas waktu transfer 24 jam.
- Membuka halaman status pesanan lewat tautan pribadi untuk mengecek status pembayaran, produksi, dan nomor resi.
- Membatalkan pesanan sendiri selama statusnya masih `PENDING_PAYMENT`.

**Admin / Bendahara**
- Mengatur detail kampanye PO (judul, periode buka dan tutup, nomor rekening tujuan).
- Mengelola master produk, varian, harga, kuota, dan zona ongkir.
- Memantau email bank yang masuk ke spreadsheet, meninjau mutasi yang bermasalah (`LATE_PAYMENT`, `DUPLICATE_PAYMENT`, `UNMATCHED`), dan melakukan pencocokan manual dengan alasan wajib.
- Memperbarui status produksi dan pengiriman (`IN_PRODUCTION`, `READY`, `SHIPPED` beserta nomor resi, atau `PICKED_UP` saat diambil di event).
- Mengekspor rekap produksi per ukuran untuk vendor dan laporan rekonsiliasi keuangan ke CSV.

---

## 3. Aturan Bisnis

### 3.1 Periode PO dan kuota varian

- Pesanan baru hanya diterima ketika waktu server berada di antara `start_at` dan `end_at` pada kampanye yang berstatus aktif.
- Setiap varian (`variant_id`) memiliki batas `quota`. Kuota tidak langsung berkurang saat barang baru diklik di keranjang, melainkan **ditahan saat checkout berhasil dibuat (`PENDING_PAYMENT`)**.
- Rumus sisa kuota yang boleh dibeli:

$$\text{available} = \text{quota} - \sum \text{qty}(\text{status} \in \{\text{PENDING\_PAYMENT}, \text{PAID}, \text{IN\_PRODUCTION}, \text{READY}, \text{SHIPPED}, \text{PICKED\_UP}, \text{COMPLETED}\})$$

### 3.2 Penanganan stok sisa 1 diperebutkan 2 pembeli

Jika stok varian sisa 1 buah lalu Pembeli A dan Pembeli B menekan tombol checkout di detik yang sama, hanya satu orang yang boleh berhasil:

1. Permintaan checkout wajib mengambil kunci proyek lewat `LockService.getScriptLock()` (`waitLock(10000)`), sehingga eksekusi berjalan antre (serial), bukan paralel.
2. Di dalam lock, sistem membaca ulang stok dan tabel `ORDER_ITEMS` langsung dari Google Sheets (bukan dari cache), lalu menghitung sisa kuota dengan rumus pada poin 3.1.
3. Pembeli A mendapat sisa 1, lalu baris `ORDERS` dan `ORDER_ITEMS` ditulis. Sebelum melepas lock, sistem memanggil `SpreadsheetApp.flush()` agar penulisan benar-benar tercatat ke sheet, dan menghapus cache katalog publik.
4. Ketika Pembeli B mendapat giliran lock, pembacaan ulang langsung melihat pesanan `PENDING_PAYMENT` milik Pembeli A sehingga `available = 0`. Pembeli B langsung ditolak dengan kode `QUOTA_EXCEEDED`.
5. Jika Pembeli A tidak membayar dalam 24 jam, pesanan A berubah menjadi `EXPIRED` dan kuota 1 unit tersebut otomatis kembali tersedia.

### 3.3 Pembentukan nominal unik

- Harga dan ongkir dihitung murni di backend dari tabel `PRODUCT_VARIANTS` dan `SHIPPING_ZONES`, tidak pernah percaya angka total dari frontend.
- Total akhir tagihan adalah:

$$\text{expected\_amount} = \text{subtotal} + \text{shipping\_fee} + \text{unique\_code}$$

- Nilai `unique_code` berada di rentang `1` sampai `999`. Sistem memilih bilangan terkecil yang belum dipakai oleh pesanan `PENDING_PAYMENT` lain yang memiliki `expected_amount` yang sama. Dengan cara ini, **tidak pernah ada dua pesanan aktif menunggu bayar dengan nominal tagihan yang persis sama**.
- Alokasi kode unik dilakukan di dalam lock yang sama dengan pengecekan kuota.
- Jika seluruh 999 variasi untuk nominal dasar yang sama sedang terpakai secara bersamaan, sistem menolak checkout sementara dan meminta pembeli mencoba kembali.

### 3.4 Batas waktu pembayaran dan pencocokan mutasi

- Batas waktu bayar adalah **24 jam** sejak `created_at`.
- Trigger latar belakang mengecek email notifikasi uang masuk yang lolos verifikasi pengirim dan DKIM, lalu menjalankan pencocokan berdasarkan aturan berikut:

| Kondisi mutasi yang diparsing | Status mutasi | Aksi terhadap pesanan |
|---|---|---|
| Nominal sama dengan `expected_amount` satu pesanan `PENDING_PAYMENT` dan waktu email di dalam jendela bayar | `MATCHED` | Pesanan berubah menjadi `PAID` |
| Nominal cocok dengan pesanan yang sudah terlanjur `EXPIRED` | `LATE_PAYMENT` | Tetap `EXPIRED`, masuk antrean tinjauan bendahara |
| Nominal cocok dengan pesanan yang sudah `PAID` | `DUPLICATE_PAYMENT` | Pesanan tetap `PAID`, masuk antrean tinjauan untuk refund manual |
| Nominal tidak cocok dengan pesanan mana pun | `UNMATCHED` | Tidak mengubah pesanan, masuk antrean tinjauan bendahara |
| Email gagal pemeriksaan DKIM atau berasal dari domain pengirim asing | `REJECTED_SPOOF` | Diabaikan dari pencocokan, dicatat sebagai anomali keamanan |
| `message_id` email sudah tercatat di `BANK_EMAILS` | Diabaikan | Tidak diproses ulang (idempoten) |

### 3.5 Diagram status pesanan

```mermaid
stateDiagram-v2
    [*] --> PENDING_PAYMENT
    PENDING_PAYMENT --> PAID: Email bank cocok / manual match
    PENDING_PAYMENT --> EXPIRED: Lewat 24 jam belum bayar
    PENDING_PAYMENT --> CANCELLED: Dibatalkan pembeli
    EXPIRED --> PAID: Late payment disetujui bendahara
    PAID --> IN_PRODUCTION: PO ditutup / masuk produksi
    IN_PRODUCTION --> READY: Barang selesai diproduksi
    READY --> SHIPPED: Dikirim ekspedisi (isi resi)
    READY --> PICKED_UP: Diambil di booth event
    SHIPPED --> COMPLETED: Diterima pembeli
    PICKED_UP --> COMPLETED: Selesai serah terima
    PAID --> REFUNDED: Refund manual oleh bendahara
```

- Semua transisi di atas divalidasi di `Logic.gs`. Perubahan status yang melompat di luar diagram ditolak sistem.
- Setiap perubahan status oleh admin atau bendahara wajib mencatat aktor, waktu, alasan, nilai lama, dan nilai baru ke `AUDIT_LOG`.

---

## 4. Rancangan Data

### 4.1 Entitas dan relasi

**Master dan referensi**

| Entitas | Kolom utama | Keterangan |
|---|---|---|
| `CAMPAIGN` | `campaign_id`, `title`, `start_at`, `end_at`, `bank_name`, `account_no`, `account_holder`, `status` | Profil PO aktif dan rekening tujuan |
| `PRODUCTS` | `product_id`, `campaign_id`, `name`, `description`, `image_url`, `is_active` | Daftar barang PO |
| `PRODUCT_VARIANTS` | `variant_id`, `product_id`, `sku`, `size`, `color`, `price`, `quota` | Varian barang dan batas kuota PO |
| `SHIPPING_ZONES` | `zone_id`, `zone_name`, `pickup_flag`, `flat_fee`, `is_active` | Zona ongkir datar dan opsi ambil di event |
| `ORDER_STATUS` | `code`, `label`, `sort_order`, `holds_quota` | Reference data status dan penanda tahan kuota |
| `SETTINGS` | `key`, `value` | Pengaturan non-rahasia (batas jam bayar, rentang kode unik) |

**Transaksi**

| Entitas | Kolom utama | Keterangan |
|---|---|---|
| `CUSTOMERS` | `customer_id`, `full_name`, `whatsapp`, `email`, `address`, `consent_pdp`, `consent_at` | Data pribadi pembeli dan bukti persetujuan UU PDP |
| `ORDERS` | `order_id`, `customer_id`, `zone_id`, `subtotal`, `shipping_fee`, `unique_code`, `expected_amount`, `status`, `token_hash`, `created_at`, `expires_at`, `paid_at` | Header transaksi pembelian |
| `ORDER_ITEMS` | `order_item_id`, `order_id`, `variant_id`, `qty`, `unit_price`, `line_total` | Rincian varian dan jumlah per pesanan |
| `SHIPMENTS` | `shipment_id`, `order_id`, `fulfillment_method`, `courier`, `tracking_no`, `shipped_at`, `picked_up_at` | Data pengiriman atau serah terima di event |

**Email bank, rekonsiliasi, dan audit**

| Entitas | Kolom utama | Keterangan |
|---|---|---|
| `BANK_EMAILS` | `email_row_id`, `message_id`, `received_at`, `from_header`, `subject`, `raw_body`, `auth_results`, `dkim_pass`, `is_test`, `processed` | Lapisan mentah (raw layer) salinan email dari Gmail bendahara |
| `BANK_MUTATIONS` | `mutation_id`, `email_row_id`, `amount`, `txn_time`, `sender_name`, `match_status`, `order_id`, `matched_by`, `note` | Hasil ekstraksi nominal dan status pencocokan |
| `AUDIT_LOG` | `audit_id`, `actor`, `action`, `entity`, `entity_id`, `old_value`, `new_value`, `reason`, `created_at` | Jejak perubahan data dan pencocokan manual |

### 4.2 Keputusan desain penting

**`BANK_EMAILS` disimpan terpisah sebagai raw layer.**
Semua email yang cocok dengan filter pencarian disalin apa adanya ke `BANK_EMAILS` sebelum diparsing menjadi angka di `BANK_MUTATIONS`. Jika format email bank suatu saat berubah dan parser salah membaca teks, data mentahnya masih ada di spreadsheet sehingga bisa diparsing ulang tanpa kehilangan jejak bukti.

**Kode unik menjadi pengaman utama terhadap ambiguitas transfer.**
Nama pengirim pada mutasi bank sering terpotong atau berbeda dengan nama panggilan pembeli di form checkout. Karena setiap pesanan aktif dijamin memiliki `expected_amount` yang unik, pencocokan bertumpu pada nominal eksak dan rentang waktu, bukan tebak-tebakan kemiripan nama.

**Harga satuan disalin ke `ORDER_ITEMS.unit_price`.**
Meskipun harga master berada di `PRODUCT_VARIANTS.price`, sistem menyalin harga saat checkout ke `ORDER_ITEMS` agar perubahan harga oleh admin di masa depan tidak merusak nilai tagihan pesanan lama.

**Token akses pembeli disimpan sebagai hash (`token_hash`).**
Tautan status pesanan memakai token acak yang hanya diberikan sekali saat checkout, sementara database hanya menyimpan hasil hash SHA-256. Data sensitif akun seperti kredensial admin tidak disimpan di spreadsheet, melainkan di Script Properties.

### 4.3 Normalisasi

Di paper (Bab III), rancangan database diturunkan dari satu tabel datar Google Forms PO sebelum aplikasi dibuat:

- **UNF:** satu baris Google Forms menampung nama pembeli, nomor WA, alamat, daftar barang dan ukuran dalam satu sel teks (misal `"Kaos L x1, Hoodie M x2"`), ongkir, total bayar, file screenshot, serta status kirim.
- **1NF:** daftar barang yang menumpuk di satu sel dipecah menjadi baris-baris tersendiri pada `ORDER_ITEMS`, sehingga setiap sel hanya menyimpan satu nilai atomik.
- **2NF:** atribut yang hanya bergantung pada sebagian kunci atau deskripsi entitas (nama produk, ukuran, harga varian, tarif zona ongkir, data pelanggan) dipindahkan ke `PRODUCTS`, `PRODUCT_VARIANTS`, `SHIPPING_ZONES`, dan `CUSTOMERS`.
- **3NF:** ketergantungan transitif dihilangkan; data mutasi bank dipisah ke `BANK_EMAILS` dan `BANK_MUTATIONS`, sedangkan pengiriman dipisah ke `SHIPMENTS` supaya tabel `ORDERS` hanya bergantung pada kunci primernya sendiri.

### 4.4 Kamus data

Setiap kolom pada ketiga belas sheet didaftarkan ke dalam kamus data di Bab III dan Lampiran A paper: nama kolom, tipe data, batas panjang, wajib atau opsional, format validasi, nilai yang diizinkan, serta contoh isi.

### 4.5 Aturan kualitas data

| No | Aturan | Dimensi | Cara uji |
|---|---|---|---|
| 1 | Tidak ada dua pesanan `PENDING_PAYMENT` dengan `expected_amount` sama | Uniqueness | Query duplikat pada `ORDERS` aktif |
| 2 | Total `qty` terjual dan tertahan per varian tidak melebihi `quota` | Validity | Agregasi `ORDER_ITEMS` vs `PRODUCT_VARIANTS.quota` |
| 3 | `expected_amount` sama dengan hasil hitung `subtotal + shipping_fee + unique_code` | Accuracy | Rekalkulasi baris vs nilai tersimpan |
| 4 | Setiap `ORDER_ITEMS` menunjuk `order_id` dan `variant_id` yang valid | Referential integrity | Pemeriksaan foreign key antar sheet |
| 5 | Setiap pesanan memiliki minimal satu baris di `ORDER_ITEMS` | Completeness | Left join `ORDERS` ke `ORDER_ITEMS` |
| 6 | Setiap pesanan `PAID` terhubung ke tepat satu mutasi `MATCHED` atau satu catatan audit manual | Completeness | Cek silang `ORDERS` vs `BANK_MUTATIONS` dan `AUDIT_LOG` |
| 7 | Satu `message_id` email tidak muncul lebih dari satu kali di `BANK_EMAILS` | Uniqueness | Cek duplikat `message_id` |
| 8 | Email dengan `dkim_pass = false` tidak boleh menghasilkan mutasi `MATCHED` | Validity | Cek `BANK_EMAILS` bergabung `BANK_MUTATIONS` |
| 9 | Perpindahan status pesanan mengikuti diagram status | Validity | Uji aturan transisi di `Logic.gs` |
| 10 | Nomor WhatsApp pembeli valid (format Indonesia `08...` atau `628...`) dan email berformat benar | Validity | Regex validasi input |

---

## 5. Otomatisasi dan Arsitektur Performa

### 5.1 Arsitektur aplikasi ringan (anti-lemot di Apps Script + Sheets)

Aplikasi Apps Script + Google Sheets sering terasa lambat karena setiap klik memicu pembacaan banyak tab sheet atau pemanggilan API berulang dalam loop. Untuk menjaga waktu respon tetap cepat di `PreOrderMerchApp`, diterapkan lima aturan arsitektur:

1. **Cache katalog di RAM (`CacheService.getScriptCache()`):** gabungan data `CAMPAIGN`, `PRODUCTS`, `PRODUCT_VARIANTS` (termasuk sisa kuota terkini), dan `SHIPPING_ZONES` dirangkai menjadi satu JSON key `PUBLIC_CATALOG_V1`. Ukuran datanya untuk satu katalog hanya sekitar 5 sampai 15 KB, jauh di bawah batas 100 KB per key yang ditetapkan Google Apps Script. Pembeli yang membuka halaman depan tidak memicu pembacaan ke Sheets selama cache masih hangat.
2. **Invalidasi cache selektif:** cache hanya dihapus tepat ketika terjadi perubahan stok atau harga (checkout baru, pembatalan, pesanan kedaluwarsa, atau edit katalog oleh admin).
3. **Satu endpoint gabungan saat buka halaman (`get_catalog_bundle`):** frontend hanya melakukan satu panggilan HTTP untuk mengambil seluruh data katalog, varian, stok, dan zona ongkir sekaligus.
4. **Operasi batch penuh (Zero I/O in loops):** kode dilarang memanggil `getValue()`, `setValue()`, atau `appendRow()` di dalam perulangan `for`. Seluruh pembacaan memakai satu kali `getDataRange().getValues()`, dan penulisan multi-baris memakai satu kali `setValues()`.
5. **Pemisahan jalur pembeli dan jalur email:** pemindaian `GmailApp` tidak pernah dijalankan saat pembeli membuka katalog, checkout, atau mengecek status. Proses membaca Gmail murni berjalan di time-driven trigger latar belakang (setiap 5 menit) dan tombol manual "Sinkronkan Email" khusus di halaman admin.

### 5.2 Pipeline pembacaan email bank dan rekonsiliasi

```mermaid
sequenceDiagram
    participant TR as Trigger 5 Menit
    participant AS as Apps Script (MailIngest)
    participant GM as Gmail Bendahara
    participant SH as Sheets (BANK_EMAILS / ORDERS)

    TR->>AS: Jalankan syncBankEmails()
    AS->>GM: search(query sempit pengirim + belum dibaca/label)
    GM-->>AS: Daftar GmailMessage baru
    AS->>AS: Cek Message-ID (dedupe) & header Authentication-Results (DKIM)
    AS->>SH: Batch tulis pesan mentah ke BANK_EMAILS
    AS->>AS: parseBankEmail() -> nominal & waktu
    AS->>SH: Ambil ORDERS PENDING_PAYMENT, cocokkan nominal unik
    alt Nominal cocok & DKIM valid
        AS->>SH: Update status -> PAID + tulis BANK_MUTATIONS + invalidasi cache
    else Anomali (telat / ganda / tidak cocok / spoof)
        AS->>SH: Tandai status anomali di BANK_MUTATIONS untuk review bendahara
    end
```

**Pengamanan saluran email:**
- Pencarian `GmailApp.search()` dibatasi memakai query sempit (pengirim resmi bank atau label khusus `po-bank` yang diatur lewat filter Gmail), sehingga skrip tidak memindai inbox pribadi secara luas.
- Header `Authentication-Results` pada `GmailMessage.getHeader('Authentication-Results')` diperiksa untuk memastikan `dkim=pass` berasal dari domain resmi pengirim (RFC 6376). Email tiruan dari pengirim lain ditolak dan dicatat sebagai `REJECTED_SPOOF`.
- Disarankan memakai akun Gmail khusus kepanitiaan atau bendahara, bukan akun Gmail pribadi utama.
- Untuk pengetesan lokal via `simulator/send_bank_email.py` yang dikirim dari akun penguji pribadi, tersedia flag `ALLOW_TEST_SENDER` di Script Properties (mati secara default di produksi) yang menandai baris tersebut dengan `is_test = true`.

### 5.3 Pelepasan kuota otomatis (expiry job)

- Trigger berkala (setiap 10 atau 15 menit) memindai `ORDERS` yang berstatus `PENDING_PAYMENT` dengan `expires_at < now`.
- Pesanan yang lewat batas 24 jam diubah statusnya menjadi `EXPIRED`, dicatat ke `AUDIT_LOG` dengan aktor `SYSTEM_EXPIRY`, lalu cache `PUBLIC_CATALOG_V1` dihapus agar kuota varian yang sempat tertahan langsung kembali tersedia untuk pembeli lain.

### 5.4 Laporan pendukung

- Rekap kebutuhan produksi per produk dan varian ukuran/warna (untuk diserahkan ke vendor konveksi setelah PO ditutup).
- Laporan rekonsiliasi antara total uang masuk di `BANK_MUTATIONS` (`MATCHED`) dengan total nilai pesanan `PAID` (termasuk rincian pendapatan kode unik dan daftar mutasi `LATE_PAYMENT` / `UNMATCHED`).
- Ekspor data laporan ke CSV untuk lampiran paper dan arsip bendahara.

---

## 6. Struktur Folder

```text
Tugas/PreOrderMerchApp/
|-- apps-script/                  # Kode backend yang di-deploy ke Google Apps Script
|   |-- Code.gs                   # Single HTTP router (doGet / doPost)
|   |-- Logic.gs                  # Pure logic (anti-race, kode unik, parser email, matcher, pricing)
|   |-- Auth.gs                   # Autentikasi admin/bendahara & verifikasi token pesanan
|   |-- Catalog.gs                # CRUD master produk, varian, zona ongkir + CacheService bundle
|   |-- Orders.gs                 # Checkout atomik (LockService + flush), pembatalan, cek status
|   |-- MailIngest.gs             # Trigger GmailApp, pemeriksaan DKIM, tulis raw BANK_EMAILS
|   |-- Reconcile.gs              # Pencocokan mutasi ke pesanan, expiry job, manual match admin
|   |-- Fulfillment.gs            # Update status produksi, resi pengiriman, dan pickup event
|   |-- Reports.gs                # Rekap ukuran produksi, rekonsiliasi keuangan, ekspor CSV
|   |-- AuditLog.gs               # Pencatatan perubahan dan intervensi manual
|   |-- Setup.gs                  # Inisialisasi 13 sheet, header, dan data master awal
|   `-- Tests.gs                  # Runner uji cepat di editor Apps Script
|-- frontend/                     # Antarmuka statis yang di-deploy (HTML/CSS/JS ringan)
|   |-- index.html                # Halaman utama katalog, sisa kuota, dan keranjang belanja
|   |-- checkout.html             # Form data pembeli, consent UU PDP, dan pilih ongkir/pickup
|   |-- order.html                # Instruksi nominal unik + rekening tujuan + pelacakan status
|   |-- admin.html                # Konsol admin/bendahara (katalog, review mutasi, resi, laporan)
|   `-- css/ js/                  # Aset statis tanpa framework berat + caching di sessionStorage
|-- simulator/                    # HANYA LOKAL (tidak di-deploy): alat uji dan generator demo
|   |-- seed_orders.py            # Pembangkit data demo PO
|   `-- send_bank_email.py        # Pengirim email tiruan mutasi bank ke Gmail uji
|-- tests/                        # HANYA LOKAL (tidak di-deploy): unit test otomatis Node.js
|   `-- logic.test.js             # Uji stok=1 vs 2 checkout, kode unik, parser, matcher 6 cabang
|-- OUTLINE.md                    # Dokumen perencanaan proyek dan paper ini
|-- RESEARCH_NOTES.md             # Ringkasan riset sumber primer teknis
|-- LAPORAN.md                    # Draf naskah paper
`-- README.md                     # Panduan instalasi, konfigurasi trigger, dan cara uji lokal
```

---

## 7. Outline Paper

**KATA PENGANTAR · DAFTAR ISI · DAFTAR TABEL · DAFTAR GAMBAR**

### BAB I - Pendahuluan
- Latar belakang: praktik PO merchandise lewat Google Forms, masalah bukti transfer screenshot yang bisa dimanipulasi, risiko overselling varian stok terbatas, dan beban rekap manual.
- Identifikasi masalah: ketiadaan kunci transaksi pada form statis, verifikasi pembayaran masih bertumpu pada dokumen sisi pembeli, data ukuran dan ongkir tercampur dalam satu sheet datar.
- Rumusan masalah, tujuan, batasan masalah (satu kampanye, verifikasi berbasis email notifikasi bank, simulator khusus uji lokal), dan manfaat.

### BAB II - Landasan Teori
- Konsep manajemen data dan kerangka DAMA-DMBOK (11 knowledge area).
- Pemodelan data (konseptual, logis, fisik) dan normalisasi (UNF sampai 3NF).
- Manajemen data referensi dan master data (katalog varian, zona ongkir, tabel status).
- Integrasi data dari sumber semi-terstruktur (parsing email notifikasi transaksi) serta pola raw layer dan parsed layer.
- Konkurensi data (race condition pada akses bersama dan mutual exclusion via lock).
- Dimensi kualitas data (uniqueness, validity, accuracy, completeness, referential integrity).
- Keamanan data dan tata kelola privasi: verifikasi DKIM (RFC 6376) serta UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi (konsen eksplisit, minimalisasi data, keamanan penyimpanan).

### BAB III - Analisis dan Perancangan
- Profil objek kasus: alur PO merchandise influencer/event.
- Perbandingan proses bisnis lama (Google Forms + screenshot + rekap manual) dengan proses baru (checkout terkunci + kode unik + pembacaan email bank otomatis).
- Pemetaan masalah ke knowledge area DAMA-DMBOK.
- Kebutuhan fungsional, non-fungsional (termasuk target respon cepat lewat cache dan batch I/O), dan use case aktor.
- ERD konseptual, logis, dan fisik; proses normalisasi dari sheet Google Forms menjadi 13 sheet; kamus data lengkap.
- Perancangan alur penguncian stok (`LockService` + `flush()`), algoritma kode unik, verifikasi DKIM, dan 6 cabang pencocokan mutasi.

### BAB IV - Implementasi dan Pengujian
- Struktur modul backend Apps Script, pemisahan fungsi murni di `Logic.gs`, dan frontend ringan.
- Implementasi teknik optimasi kecepatan (`CacheService`, composite bootstrap endpoint, batch read/write).
- Antarmuka pembeli dan konsol admin/bendahara (screenshot).
- Pengujian unit lokal via `node tests/logic.test.js`: kasus stok 1 diperebutkan 2 pembeli, bentrokan kode unik, variasi format email, 6 cabang matcher, dan transisi status.
- Pengujian skenario end-to-end dengan simulator lokal: checkout normal, overselling tertolak, salah nominal (`UNMATCHED`), telat bayar (`LATE_PAYMENT`), transfer ganda (`DUPLICATE_PAYMENT`), email duplikat (idempoten), dan email palsu (`REJECTED_SPOOF`).
- Pengukuran metrik kualitas data (target: 0 overselling, 0 duplikasi nominal aktif, 0 status `PAID` tanpa bukti mutasi valid atau catatan audit).
- Keterbatasan sistem: batas kuota Apps Script (waktu eksekusi maksimal 6 menit per run, batas nilai cache 100 KB), ketergantungan pada ketersediaan email notifikasi dari bank penerima (SeaBank secara baku mengutamakan push notification aplikasi sehingga memerlukan verifikasi kanal email sebelum penggunaan uang nyata), serta keterlambatan sinkronisasi sesuai interval trigger 1-5 menit.

### BAB V - Kesimpulan dan Saran
- Jawaban atas rumusan masalah berdasarkan hasil uji sistem dan kualitas data.
- Kontribusi proyek dalam menerapkan prinsip Data Management pada kasus bisnis UMKM/komunitas berbiaya rendah.
- Saran pengembangan: integrasi API mutasi atau webhook bank/QRIS resmi saat volume transaksi membesar, dukungan multi-influencer, dan integrasi pelacakan ongkir otomatis.

**DAFTAR PUSTAKA · LAMPIRAN**
- Lampiran A: Kamus data lengkap seluruh 13 tabel.
- Lampiran B: Contoh isi data master awal dan skema sheet.
- Lampiran C: Tangkapan layar antarmuka pembeli, admin, dan hasil pembacaan email di Sheets.
- Lampiran D: Potongan kode kunci (`Logic.gs`, `Orders.gs`, `MailIngest.gs`) serta keluaran test unit Node.js.

### Pemetaan ke DAMA-DMBOK

| Knowledge Area | Wujud di Proyek |
|---|---|
| Ch.3 Data Governance | Pemisahan peran pembeli vs admin/bendahara, aturan status pesanan, jejak intervensi di `AUDIT_LOG` |
| Ch.4 Data Architecture | Pemisahan penyimpanan Sheets, lapisan layanan Apps Script, lapisan presentasi statis, serta lapisan raw dan parsed untuk data email |
| Ch.5 Data Modeling & Design | ERD tiga tingkat, normalisasi UNF sampai 3NF dari form PO datar, dan kamus data |
| Ch.6 Data Storage & Operations | Pengelolaan spreadsheet dengan constraint keunikan, penguncian `LockService`, `flush()`, dan `CacheService` |
| Ch.7 Data Security | Verifikasi header DKIM, penolakan email palsu, hashing token akses, penyimpanan rahasia di Script Properties, dan konsen UU PDP |
| Ch.8 Data Integration & Interoperability | Ekstraksi data semi-terstruktur dari Gmail via `GmailApp` dan rekonsiliasi otomatis dengan tabel pesanan |
| Ch.9 Document & Content Management | Pengarsipan teks mentah email bank sebagai bukti transaksi dan ekspor laporan produksi/keuangan ke CSV |
| Ch.10 Reference & Master Data | Pengelolaan `CAMPAIGN`, `PRODUCTS`, `PRODUCT_VARIANTS`, `SHIPPING_ZONES`, dan `ORDER_STATUS` |
| Ch.11 Data Warehousing & BI | Agregasi laporan penjualan per varian ukuran untuk vendor dan rekap rekonsiliasi pemasukan |
| Ch.12 Metadata | Kamus data lengkap, penamaan kolom seragam, serta pelacakan atribut uji (`is_test`) |
| Ch.13 Data Quality | Sepuluh aturan kualitas data beserta hasil pemeriksaannya pada data transaksi dan mutasi |

---

## 8. Rencana Kerja

| Tahap | Keluaran | Catatan |
|---|---|---|
| 0 | `OUTLINE.md` dan `RESEARCH_NOTES.md` | Selesai pada sesi ini |
| 1 | `Setup.gs` (13 sheet + seed master PO) dan `Logic.gs` dasar | Skema siap uji |
| 2 | Unit test `tests/logic.test.js` (stok=1 race check, kode unik, parser, matcher 6 cabang) | Jalan di Node lokal sebelum UI dibuat |
| 3 | `Catalog.gs` + `CacheService` bundle + `Orders.gs` (`LockService` + `flush()`) | Jalur utama checkout anti-overselling dan cepat |
| 4 | `MailIngest.gs` + `Reconcile.gs` (baca Gmail, cek DKIM, cocokkan mutasi, expiry job) | Memakai regex asumsi sampai ada contoh email asli |
| 5 | `Fulfillment.gs`, `Reports.gs`, `AuditLog.gs`, `Auth.gs`, `Code.gs` | Lengkap seluruh endpoint admin dan pembeli |
| 6 | Antarmuka pembeli (`index.html`, `checkout.html`, `order.html`) | Vanilla HTML/CSS/JS ringan dengan cache lokal |
| 7 | Konsol `admin.html` (kelola varian/kuota, review mutasi anomali, input resi, CSV) | |
| 8 | Simulator Python lokal (`simulator/send_bank_email.py`, `seed_orders.py`) | Uji skenario E2E tanpa deploy simulator |
| 9 | Draf paper `LAPORAN.md` (disunting dengan humanizer) dan tangkapan layar uji | |
| 10 | `README.md`, panduan deploy Web App, dan pemeriksaan akhir sebelum pengumpulan | |

---

## 9. Keputusan Final dan Persiapan Sebelum Tahap 4

| Topik | Keputusan |
|---|---|
| Nama folder proyek | `Tugas/PreOrderMerchApp` |
| Pembayaran | Transfer ke rekening SeaBank bendahara, tanpa payment gateway |
| Identifikasi pembayaran | Kode unik 1 sampai 999 rupiah, unik di antara pesanan `PENDING_PAYMENT` |
| Ongkir | Tarif datar per zona (`Jabodetabek`, `Pulau Jawa`, `Luar Jawa`) plus ambil di event (Rp0) |
| Batas waktu bayar | 24 jam sejak checkout |
| Akses pembeli | Guest checkout tanpa login (pelacakan lewat tautan `order_id` + token) |
| Simulator dan unit test | Khusus pengetesan lokal dan dokumentasi bukti paper, tidak di-deploy |

### Yang perlu disiapkan sebelum implementasi tahap pembacaan email

1. **Verifikasi kanal notifikasi SeaBank:** hasil pemeriksaan dokumentasi resmi `seabank.co.id` menunjukkan bahwa notifikasi transaksi SeaBank secara baku dikirim lewat push notification aplikasi mobile, bukan email rutin per mutasi masuk. Sebelum memakai uang sungguhan, bendahara perlu memastikan apakah rekening tujuannya memang mengirimkan email notifikasi dana masuk. Jika tidak, skema parser dan `BANK_EMAILS` tetap kompatibel dipakai pada rekening bank penerima yang menyediakan email notifikasi transaksi masuk atau meneruskan notifikasi resmi ke inbox bendahara.
2. **Satu contoh email asli (data pribadi disamarkan):** dibutuhkan untuk mengunci pola regex di `parseBankEmail()` pada `Logic.gs`.
3. **Akun Gmail khusus bendahara:** disarankan membuat atau memakai akun Gmail terpisah dari email pribadi agar hak akses skrip hanya menyentuh kotak masuk transaksi PO.

---

## 10. Referensi Awal

- DAMA International. (2017). *DAMA-DMBOK: Data Management Body of Knowledge* (2nd ed.). Technics Publications.
- Hoberman, S. (2014). *Data Modeling Made Simple* (2nd ed.). Technics Publications.
- Sebastian-Coleman, L. (2013). *Measuring Data Quality for Ongoing Improvement*. Morgan Kaufmann.
- Republik Indonesia. (2022). *Undang-Undang Nomor 27 Tahun 2022 tentang Pelindungan Data Pribadi*.
- Crocker, D., Hansen, T., & Kucherawy, M. (2011). *DomainKeys Identified Mail (DKIM) Signatures* (RFC 6376). IETF.
- Google. (2026). *Apps Script Reference: LockService, CacheService, GmailApp, SpreadsheetApp.flush(), and Quotas*. https://developers.google.com/apps-script
- Bank SeaBank Indonesia. (2026). *Syarat dan Ketentuan Layanan serta Kanal Resmi Notifikasi*. https://www.seabank.co.id
