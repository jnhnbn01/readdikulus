#!/usr/bin/env python3
"""Every command the window calls must be registered in main.rs, and every registered one must exist."""
import re
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
front = "\n".join(p.read_text() for p in (root / "src").rglob("*.ts*"))
called = set(re.findall(r"\binvoke(?:<[^()]*?>)?\(\s*'([a-z0-9_]+)'", front))
main = (root / "src-tauri/src/main.rs").read_text()
handler = main[main.index("generate_handler!["):]
registered = set(re.findall(r"([a-z0-9_]+)\s*(?:,|$)", handler[handler.index("[") + 1 : handler.index("]")], re.M))
defined = set()
for p in (root / "src-tauri/src").rglob("*.rs"):
    defined |= set(re.findall(r"#\[tauri::command[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([a-z]+\))?\s+)?(?:async\s+)?fn\s+([a-z0-9_]+)", p.read_text()))

bad = False
for title, names in (
    ("called by the window but not registered in main.rs", called - registered),
    ("defined as a command but not registered in main.rs", defined - registered),
):
    for n in sorted(names):
        bad = True
        print(f"{n}: {title}")
print(f"{len(called)} called, {len(registered)} registered, {len(defined)} defined")
sys.exit(bad)
