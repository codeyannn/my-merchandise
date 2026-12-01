# PreOrderMerchApp

Aplikasi pre-order merchandise berbasis **Google Sheets (13 tabel 3NF)**, **Google Apps Script**, **Google OAuth Admin**, **QRIS Dinamis ShopeePay Merchant**, dan **verifikasi email mutasi + DKIM (RFC 6376)**.

## 1. Struktur Proyek
- `apps-script/`: 12 berkas backend `.gs` + `appsscript.json` untuk di-deploy ke Google Apps Script.
- `frontend/`: Antarmuka statis (`index.html`, `checkout.html`, `order.html`, `admin.html`) siap deploy ke Netlify.
- `tests/`: Unit test (`logic.test.js`) dan integration test VM (`integration.test.js`) khusus lokal.
- `simulator/`: Alat uji Python (`send_bank_email.py`, `seed_orders.py`) khusus lokal (tidak di-deploy).

## 2. Langkah Deploy Backend (Google Sheets + Apps Script)
1. Buat Google Spreadsheet baru, lalu buka **Extensions > Apps Script**.
2. Salin seluruh file dari `apps-script/` (termasuk `appsscript.json`).
3. Jalankan fungsi `setupPreOrderSheets()` satu kali untuk membentuk 13 tab dan data seed awal Official Merch Event.
4. Di **Project Settings > Script Properties**, isi properti berikut:
   - `GOOGLE_CLIENT_ID`: Web OAuth Client ID dari Google Cloud Console.
   - `ADMIN_EMAILS`: Daftar email admin/bendahara dipisah koma.
   - `TOKEN_PEPPER`: String acak >= 32 karakter untuk hashing token pelacakan pembeli.
   - `QRIS_STATIC_PAYLOAD`: String QRIS Statis ShopeePay Merchant (`000201...5802ID...`).
   - `ALLOWED_EMAIL_DOMAINS`: Domain pengirim resmi (contoh: `shopeepay.co.id,seabank.co.id`).
   - `ALLOW_TEST_SENDER`: `false` di produksi (`true` hanya saat uji lokal dengan `send_bank_email.py`).
   - `ALLOW_MOCK_AUTH`: `false` di lingkungan live.
5. Jalankan `runSelfTests()` untuk memastikan runtime V8 sehat, lalu **Deploy > New deployment > Web app** (`Execute as: Me`, `Who has access: Anyone`).
6. Tambahkan 2 Time-Driven Trigger di menu **Triggers**:
   - `syncBankEmails` setiap **5 menit**.
   - `expirePendingOrders` setiap **10 menit**.

## 3. Langkah Deploy Frontend (Netlify)
1. Isi `API_URL` (URL `/exec` Apps Script) dan `GOOGLE_CLIENT_ID` di `frontend/js/config.js` (atau gunakan override `localStorage`: `PO_API_URL` dan `PO_GOOGLE_CLIENT_ID`).
2. Daftarkan origin Netlify dan `http://localhost:8091` pada **Authorized JavaScript origins** di Google Cloud Console.
3. Deploy folder `frontend/` ke Netlify (`netlify.toml` sudah mengarahkan `publish = "frontend"`).

## 4. Menjalankan Uji Lokal
```powershell
node tests/logic.test.js
node tests/integration.test.js
python simulator/send_bank_email.py --amount 150001 --scenario normal --dry-run
```
