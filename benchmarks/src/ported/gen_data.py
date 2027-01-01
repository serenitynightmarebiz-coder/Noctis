#!/usr/bin/env python3
"""Generate the JSON input used by the ported JSON filter task (3000 keys, 35,671 bytes)."""
import os

out = os.path.join(os.path.dirname(__file__), "..", "..", "build", "ported_json_data.json")
os.makedirs(os.path.dirname(out), exist_ok=True)
n = 3000
parts = [f'"k{i:04d}":{(i * 37) % 1000}' for i in range(n)]
text = "{" + ",".join(parts) + "}"
with open(out, "w") as f:
    f.write(text)
print(f"wrote {out} ({len(text)} bytes, sum={sum((i * 37) % 1000 for i in range(n))})")
