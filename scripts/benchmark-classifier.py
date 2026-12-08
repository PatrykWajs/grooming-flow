# -*- coding: utf-8 -*-
"""Classifier benchmark through the real app (headless Chromium, WASM): pick one
photo at a time on Add clothes, wait for the card, read the intake row from
IndexedDB, discard (wardrobe stays empty, so the result is pure zero-shot).
Also records every request host and the model URLs (the free/private proof).

Usage: /usr/bin/python3 scripts/benchmark-classifier.py BASE_URL PHOTO_DIR OUT_JSON
PHOTO_DIR holds the photos (never commit them: the owner's wardrobe stays out of
this public repository). Score the result against your own labels.
First run on 2026-12-08: 28 shop photos, category 25/28."""
import json, pathlib, sys, time
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

base = sys.argv[1].rstrip("/") + "/"
photos = sorted(p for p in pathlib.Path(sys.argv[2]).iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png"))
out = pathlib.Path(sys.argv[3])
READ = """async () => await new Promise((ok, bad) => {
  const r = indexedDB.open('groomingflow-db'); r.onerror = () => bad(r.error);
  r.onsuccess = () => { const tx = r.result.transaction('intake'); const q = tx.objectStore('intake').getAll();
    q.onsuccess = () => ok(q.result.map((x) => ({ status: x.status, name: x.name, fields: x.fields, prediction: x.prediction, colour: x.colour, error: x.error }))); };
})"""
hosts, results, errors = {}, [], []
with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, locale="en-GB", is_mobile=True, has_touch=True)
    ctx.on("request", lambda r: hosts.__setitem__(urlparse(r.url).netloc, hosts.get(urlparse(r.url).netloc, 0) + 1))
    model_urls = []
    ctx.on("request", lambda r: model_urls.append(r.url) if ("huggingface" in r.url or "hf.co" in r.url or "jsdelivr" in r.url) else None)
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)[:200]))
    page.on("console", lambda m: errors.append(m.text[:200]) if m.type == "error" else None)
    page.goto(base + "app/#/onboarding", wait_until="networkidle"); page.wait_for_timeout(800)
    for t in ["I'll do it later", "Next", "Start"]:
        page.get_by_role("button", name=t).first.click(); page.wait_for_timeout(300)
    page.goto(base + "app/#/add"); page.wait_for_timeout(1500)
    for n, photo in enumerate(photos):
        t0 = time.time()
        page.locator("input[type=file][multiple]").set_input_files([str(photo)])
        page.wait_for_timeout(1000)
        while time.time() < t0 + 900:
            rows = page.evaluate(READ)
            if rows and all(r["status"] in ("ready", "error") for r in rows): break
            time.sleep(2)
        dt = round(time.time() - t0, 1)
        row = rows[0] if rows else {}
        results.append({"photo": photo.name, "seconds": dt, "row": row})
        print(n + 1, photo.name[:32], dt, "s", row.get("status"), (row.get("fields") or {}).get("subcategory"), (row.get("fields") or {}).get("colourPrimary"), flush=True)
        if n == 0: page.screenshot(path=str(out.with_suffix(".first.png")))
        d = page.get_by_role("button", name="Discard")
        while d.count():
            d.first.click(); page.wait_for_timeout(400)
    out.write_text(json.dumps({"hosts": hosts, "errors": errors, "results": results, "modelUrls": sorted(set(model_urls))}, indent=1, default=str))
    print("hosts", hosts); print("errors", len(errors))
    ctx.close(); browser.close()
