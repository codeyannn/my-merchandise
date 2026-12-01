#!/usr/bin/env python3
"""
seed_orders.py (LOCAL ONLY - NOT DEPLOYED)
Generates deterministic demo checkout payloads for local testing and paper screenshots.
"""

import argparse
import json


SAMPLE_VARIANTS = [
    ("VAR-001", 135000),
    ("VAR-002", 135000),
    ("VAR-005", 285000),
    ("VAR-008", 75000),
    ("VAR-009", 25000),
]
SAMPLE_ZONES = ["ZON-01", "ZON-02", "ZON-04"]


def generate_orders(count: int):
    orders = []
    for i in range(count):
        vid, _ = SAMPLE_VARIANTS[i % len(SAMPLE_VARIANTS)]
        zone = SAMPLE_ZONES[i % len(SAMPLE_ZONES)]
        orders.append({
            "customer": {
                "full_name": f"Pembeli Demo {i + 1}",
                "whatsapp": f"0812345678{i:02d}",
                "email": f"demo{i + 1}@example.com",
                "address": "Ambil di Event" if zone == "ZON-04" else f"Jl. Dr. Setiabudhi No. {100 + i}, Bandung"
            },
            "zone_id": zone,
            "items": [{"variant_id": vid, "qty": 1}],
            "consent_pdp": True
        })
    return orders


def main():
    parser = argparse.ArgumentParser(description="Generate demo checkout payloads for PreOrderMerchApp.")
    parser.add_argument("--count", type=int, default=5)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    payloads = generate_orders(args.count)
    print(json.dumps(payloads, indent=2))


if __name__ == "__main__":
    main()
