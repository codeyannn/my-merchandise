#!/usr/bin/env python3
"""
send_bank_email.py (LOCAL ONLY - NOT DEPLOYED)
Sends or previews test bank/ShopeePay notification emails for PreOrderMerchApp E2E testing.
"""

import argparse
import datetime
import email.utils
import os
import smtplib
from email.message import EmailMessage


def build_email_content(scenario: str, amount: int, sender_name: str, order_ref: str):
    now_iso = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    if scenario == "spoof":
        subject = f"[TEST-SPOOF] Pembayaran QRIS Masuk {order_ref}"
        from_addr = "spoof-alerts@untrusted-example.invalid"
        body = f"Transfer Dari {sender_name}\nJumlah: Rp {amount:,}\nWaktu: {now_iso}".replace(",", ".")
    elif scenario == "wrong_amount":
        wrong = amount + 500
        subject = f"[TEST-UNMATCHED] Notifikasi QRIS Masuk {order_ref}"
        from_addr = os.getenv("TEST_SMTP_USER", "tester@gmail.com")
        body = f"Pembayaran QRIS diterima.\nTransfer Dari {sender_name}\nJumlah: Rp {wrong:,}\nWaktu: {now_iso}".replace(",", ".")
    elif scenario == "late":
        late_time = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%SZ")
        subject = f"[TEST-LATE] Notifikasi QRIS Masuk {order_ref}"
        from_addr = os.getenv("TEST_SMTP_USER", "tester@gmail.com")
        body = f"Pembayaran QRIS diterima.\nTransfer Dari {sender_name}\nJumlah: Rp {amount:,}\nWaktu: {late_time}".replace(",", ".")
    else:
        subject = f"[TEST-{scenario.upper()}] Notifikasi QRIS ShopeePay Masuk {order_ref}"
        from_addr = os.getenv("TEST_SMTP_USER", "tester@gmail.com")
        body = f"Pembayaran QRIS ShopeePay Merchant diterima.\nTransfer Dari {sender_name}\nJumlah: Rp {amount:,}\nWaktu: {now_iso}".replace(",", ".")
    return subject, from_addr, body


def load_dotenv():
    # Load local .env without requiring third-party python-dotenv.
    env_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env")
    if not os.path.isfile(env_path):
        return
    with open(env_path, encoding="utf-8") as handle:
        for raw_line in handle:
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            val = val.strip().strip('"').strip("'")
            if val:
                os.environ.setdefault(key.strip(), val)


def main():
    load_dotenv()
    parser = argparse.ArgumentParser(description="Send/preview test bank mutation emails for PreOrderMerchApp.")
    parser.add_argument("--amount", type=int, required=True, help="Exact expected_amount in IDR (e.g. 150001)")
    parser.add_argument("--scenario", choices=["normal", "wrong_amount", "late", "duplicate", "spoof"], default="normal")
    parser.add_argument("--sender-name", default="PEMBELI UJI")
    parser.add_argument("--order-ref", default="ORD-TEST")
    parser.add_argument("--to", default=os.getenv("PO_TREASURER_GMAIL", "treasurer@example.com"))
    parser.add_argument("--dry-run", action="store_true", help="Print email payload without sending SMTP")
    args = parser.parse_args()

    subject, from_addr, body = build_email_content(args.scenario, args.amount, args.sender_name, args.order_ref)
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = from_addr
    msg["To"] = args.to
    msg["Message-ID"] = email.utils.make_msgid(domain="po-simulator.local")
    msg.set_content(body)

    if args.dry_run:
        print("=== DRY RUN EMAIL PAYLOAD ===")
        print(f"From: {msg['From']}")
        print(f"To: {msg['To']}")
        print(f"Subject: {msg['Subject']}")
        print(f"Message-ID: {msg['Message-ID']}")
        print("--- Body ---")
        print(body)
        return

    smtp_host = os.getenv("TEST_SMTP_HOST", "smtp.gmail.com")
    smtp_port = int(os.getenv("TEST_SMTP_PORT", "465"))
    smtp_user = os.getenv("TEST_SMTP_USER", "")
    smtp_pass = os.getenv("TEST_SMTP_APP_PASSWORD", "")
    if not smtp_user or not smtp_pass:
        raise SystemExit("Set TEST_SMTP_USER and TEST_SMTP_APP_PASSWORD env vars to send real test email.")

    with smtplib.SMTP_SSL(smtp_host, smtp_port) as server:
        server.login(smtp_user, smtp_pass)
        server.send_message(msg)
    print(f"Sent {args.scenario} test email ({msg['Message-ID']}) to {args.to}.")


if __name__ == "__main__":
    main()
