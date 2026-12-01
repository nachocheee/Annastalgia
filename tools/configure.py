#!/usr/bin/env python3
"""Connect the website to your Supabase project.

Usage:  python3 tools/configure.py https://YOURPROJECT.supabase.co YOUR_PUBLISHABLE_OR_ANON_KEY

It writes the two public values into assets/js/config.js and puts your project
address into the Content-Security-Policy of every page, so the browser will
only talk to your backend. Safe to run again with new values.
"""
import pathlib
import re
import sys

if len(sys.argv) != 3:
    sys.exit(__doc__)
url, key = sys.argv[1].rstrip("/"), sys.argv[2].strip()
if not re.fullmatch(r"https://[a-z0-9-]+\.supabase\.co", url):
    sys.exit("The URL should look like https://abcdefgh.supabase.co")
if not re.fullmatch(r"[A-Za-z0-9._-]{20,}", key):
    sys.exit("That does not look like a Supabase publishable/anon key.")
if "service_role" in key or key.startswith("sb_secret_"):
    sys.exit("STOP: that is a SECRET key. Use the publishable (anon) key only.")

root = pathlib.Path(__file__).resolve().parent.parent
config = root / "assets" / "js" / "config.js"
text = config.read_text()
text = re.sub(r"supabaseUrl: '[^']*'", f"supabaseUrl: '{url}'", text)
text = re.sub(r"supabaseKey: '[^']*'", f"supabaseKey: '{key}'", text)
config.write_text(text)

count = 0
for page in list(root.glob("*.html")) + [root / "_headers"]:
    html = page.read_text()
    new = re.sub(r"connect-src 'self' https://[A-Za-z0-9-]+\.supabase\.co", f"connect-src 'self' {url}", html)
    if new != html:
        page.write_text(new)
        count += 1
print(f"Connected to {url}. Updated config.js and {count} page(s). Commit and push the changes.")
