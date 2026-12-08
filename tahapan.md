# Panduan Lengkap Setup Script Properties, Triggers, & Deploy: PreOrderMerchApp

Panduan langkah demi langkah ini melengkapi `README.md` agar seluruh konfigurasi **Google Apps Script**, **Script Properties**, **Triggers**, dan **Frontend** siap jalan tanpa error.

---

## Tahap 1: Siapkan 13 Tab Spreadsheet
1. Buka Google Spreadsheet baru milikmu, lalu klik **Extensions > Apps Script**.
2. Pastikan seluruh 12 file `.gs` dan `appsscript.json` dari folder `Tugas/PreOrderMerchApp/apps-script/` sudah disalin ke editor Apps Script (termasuk menekan ikon gir **Project Settings > Show "appsscript.json" manifest file in editor** untuk memperbarui isi `appsscript.json`), lalu tekan **Ctrl + S**.
3. Di dropdown fungsi bagian atas editor, pilih **`setupPreOrderSheets`** lalu klik **Run** satu kali (berikan izin akses Google Sheets saat diminta).
4. Kembali ke tab Google Spreadsheet dan pastikan **13 sheet** (`CAMPAIGN`, `PRODUCTS`, `PRODUCT_VARIANTS`, `SHIPPING_ZONES`, `ORDER_STATUS`, `SETTINGS`, `CUSTOMERS`, `ORDERS`, `ORDER_ITEMS`, `SHIPMENTS`, `BANK_EMAILS`, `BANK_MUTATIONS`, `AUDIT_LOG`) sudah terbentuk.

---

## Tahap 2: Mengisi `Script Properties`

Buka menu **Project Settings** (ikon roda gigi di panel kiri Apps Script) > gulir ke bagian **Script Properties** > klik **Add script property** untuk setiap baris di bawah ini:

| Property | Contoh / Nilai Siap Pakai | Cara Mendapatkan / Keterangan |
| :--- | :--- | :--- |
| **`GOOGLE_CLIENT_ID`** | `<CLIENT_ID>.apps.googleusercontent.com` | Ambil dari **Google Cloud Console > APIs & Services > Credentials > OAuth 2.0 Client IDs** (tipe *Web application*). Boleh memakai Client ID yang sama dengan proyek sebelumnya asalkan domain Netlify/localhost barunya didaftarkan di *Authorized JavaScript origins*. |
| **`ADMIN_EMAILS`** | `bendahara@domain.com` | Isi email akun Google admin/bendahara (jika lebih dari satu, pisahkan dengan koma tanpa spasi, contoh: `email1@domain.com,email2@gmail.com`). |
| **`TOKEN_PEPPER`** | `<SALIN_DARI_FILE_.ENV_LOKAL>` | String acak minimal 32 karakter (sudah disiapkan di file `.env` lokal yang di-ignore Git). Jangan commit nilainya ke GitHub dan jangan ubah lagi setelah ada pesanan aktif. |
| **`QRIS_STATIC_PAYLOAD`** | `000201010211...5802ID...6304XXXX` | Scan QRIS Statis **ShopeePay Merchant** milikmu memakai aplikasi QR scanner teks biasa, lalu salin seluruh teks mentahnya apa adanya tanpa spasi/baris baru. |
| **`ALLOWED_EMAIL_DOMAINS`** | `airpay.co.id,shopeepay.co.id,seabank.co.id` | Domain resmi pengirim email notifikasi/settlement (ShopeePay Merchant dikirim dari `reports@wallet.airpay.co.id` dengan DKIM `mg.airpay.co.id` / `airpay.co.id`). |
| **`ALLOW_TEST_SENDER`** | `false` *(saat live)* / `true` *(saat uji simulator)* | Set `true` **hanya** saat menguji `simulator/send_bank_email.py` dari Gmail uji pribadi. Setelah selesai uji coba, wajib kembalikan ke `false`. |
| **`ALLOW_MOCK_AUTH`** | `false` | Wajib `false` di lingkungan staging/produksi agar `mock_token_admin` selalu ditolak oleh backend. |
| **`BANK_EMAIL_QUERY`** *(Opsional)* | `(label:po-bank OR from:wallet.airpay.co.id OR from:shopeepay.co.id OR from:seabank.co.id) newer_than:7d` | Boleh dilewati jika memakai default. Jika kamu membuat filter label Gmail `po-bank`, cukup isi `label:po-bank newer_than:7d` supaya pencarian lebih cepat dan sempit. |

Klik **Save script properties** setelah semua properti dimasukkan.

---

## Tahap 3: Memasang 2 Triggers (Sesuai Layar *Add Trigger*)

Pada screenshot **Add Trigger for My Merchandise** yang kamu kirim, default `Select event source` masih berada di `From spreadsheet` dan `Select event type` di `On open`. **Ubah `Select event source` menjadi `Time-driven`** agar muncul pengaturan menit.

Klik **Triggers** (ikon jam di panel kiri) > **+ Add Trigger** sebanyak **2 kali** dengan pengaturan persis berikut:

### Trigger 1: Sinkronisasi Email Mutasi Bank (`syncBankEmails`)
- **Choose which function to run:** `syncBankEmails`
- **Choose which deployment should run:** `Head`
- **Select event source:** `Time-driven`
- **Select type of time based trigger:** `Minutes timer`
- **Select minute interval:** `Every 5 minutes`
- **Failure notification settings:** `Notify me daily` *(atau `Notify me immediately` saat masa testing)*
- Klik **Save** (jika muncul pop-up otorisasi izin `GmailApp`, klik *Review permissions > Advanced > Allow*).

### Trigger 2: Pelepasan Kuota Pesanan Kedaluwarsa 24 Jam (`expirePendingOrders`)
- **Choose which function to run:** `expirePendingOrders`
- **Choose which deployment should run:** `Head`
- **Select event source:** `Time-driven`
- **Select type of time based trigger:** `Minutes timer`
- **Select minute interval:** `Every 10 minutes`
- **Failure notification settings:** `Notify me daily`
- Klik **Save**.

---

## Tahap 4: Uji Self-Test & Deploy Web App GAS

1. Kembali ke menu **Editor** Apps Script, pilih file `Tests.gs`, pilih fungsi **`runSelfTests`** di toolbar atas, lalu klik **Run**.
2. Pastikan di *Execution log* muncul `status: 'ok'` dan `failed: 0`.
3. Klik **Deploy > New deployment**:
   - Klik ikon gir di sebelah *Select type* > pilih **Web app**.
   - **Description:** `PreOrderMerchApp v1`
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
4. Klik **Deploy**, lalu salin **Web app URL** yang berakhiran `/exec`.

---

## Tahap 5: Hubungkan Frontend (`config.js`), Google Cloud Console, & Deploy Netlify

1. **Perbarui `Tugas/PreOrderMerchApp/frontend/js/config.js`:**
   - Isi `API_URL` dengan URL `/exec` dari Tahap 4.
   - Isi `GOOGLE_CLIENT_ID` dengan Client ID OAuth yang sama persis dengan Tahap 2.
   - Pastikan `LOCAL_MOCK` tetap `false` dan `DEMO_MODE: false`.
2. **Daftarkan Origin di Google Cloud Console:**
   - Buka OAuth 2.0 Client ID kamu > **Authorized JavaScript origins** > klik **+ ADD URI**:
     - Origin Netlify kamu (contoh: `https://<nama-site>.netlify.app`, tanpa `/` di akhir).
     - `http://localhost:8091` (jika ingin tes Google Login di lokal).
   - Klik **Save**.
3. **Deploy Frontend ke Netlify:**
   - Hubungkan repo/folder `Tugas/PreOrderMerchApp` ke Netlify (file `netlify.toml` otomatis mem-publish folder `frontend/`), atau drag-and-drop folder `frontend/` ke Netlify Drop.

---

## Tahap 6: Checklist Uji Cepat Setelah Deploy
1. Buka `index.html`: pastikan 4 produk seed (`Kaos Oversize`, `Hoodie Boxy`, `Tote Bag`, `Sticker Pack`) tampil dengan status **PO DIBUKA**.
2. Lakukan checkout 1 item (`Ambil di Event` Rp 0 atau zona ongkir) > pastikan halaman `order.html` memunculkan QRIS Dinamis ShopeePay Merchant beserta nominal unik dan timer 24 jam.
3. Buka `admin.html` > klik **Sign in with Google** > pastikan masuk ke dashboard admin, lalu coba tombol **Sinkronkan Email** dan tab **Laporan & CSV**.
