# -*- coding: utf-8 -*-
"""First-run gate: a fresh browser goes through onboarding and must land on Add
clothes, stay there, and still be there after a reload (2026-12-08: "Start"
sent the first run back to screen 1 of 3, because the route guard read a stale
live copy of the settings).

Usage: /usr/bin/python3 scripts/check-onboarding.py <base-url>
  e.g. http://localhost:4173/grooming-flow/  or  https://patrykwajs.github.io/grooming-flow/
Exit 0 when every check passes, 1 otherwise.
"""
import sys

from playwright.sync_api import sync_playwright

base = sys.argv[1].rstrip("/") + "/"
failures = []

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, locale="en-GB", is_mobile=True, has_touch=True)
    page = ctx.new_page()
    page.goto(base + "app/", wait_until="load")
    page.wait_for_timeout(1500)
    print("open:", page.evaluate("location.hash"))
    if page.evaluate("location.hash") != "#/onboarding":
        failures.append("a fresh browser did not open on onboarding")
    for label in ["I'll do it later", "Next", "Start"]:
        page.get_by_role("button", name=label, exact=True).click()
        page.wait_for_timeout(200)
    for moment in ["after Start", "2 s later", "after reload"]:
        if moment == "2 s later":
            page.wait_for_timeout(2000)
        if moment == "after reload":
            page.reload(wait_until="load")
            page.wait_for_timeout(2000)
        where = page.evaluate("location.hash")
        print(f"{moment}: {where}")
        if where != "#/add":
            failures.append(f"{moment}: {where}, expected #/add")
    ctx.close()
    browser.close()

print("onboarding gate:", "passed" if not failures else "FAILED " + "; ".join(failures))
sys.exit(1 if failures else 0)
