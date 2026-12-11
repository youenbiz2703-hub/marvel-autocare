# Browser tests

Click through the demo build in a real browser (Chromium via Playwright), as counter
staff, manager and owner, and fail on any page error.

| Script | Covers |
|---|---|
| `flow1_counter.py` | Find customer, register, sell, use a wash, discount with manager PIN, customer page and QR |
| `flow2_owner_import.py` | Owner settings, staff, import of old SIS data with problem rows |
| `flow3_queue_sizes_closing.py` | Wash queue, SUV/MPV prices, receipt, day closing |
| `flow4_phase2.py` | Customer messages, online purchase, offers on/off, condition photos, marketing campaign, cameras and alerts |

```bash
pip install playwright pillow && playwright install chromium
cd app && npm run build:artifact
python3 e2e/serve.py &            # demo on :4177
for f in e2e/flow*.py; do python3 "$f"; done
```

Each script prints what it checked and ends with `errors: []` when the page had no errors.
Screenshots go to `e2e/shots/` (not committed).
