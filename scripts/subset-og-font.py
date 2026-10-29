"""Subset Droid Sans Fallback so Open Graph images can draw Chinese and Latin."""

from pathlib import Path

from fontTools.subset import Subsetter
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path("/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf")
OUTPUT = ROOT / "src/assets/fonts/og-sans-subset.ttf"
TEXT_PATHS = [
    ROOT / "src/lib/home-copy.ts",
    ROOT / "src/lib/invite-copy.ts",
    ROOT / "src/app/og/route.tsx",
]

chars = set("Agent BridgeABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,;:!?-—'\"/()[]")
for path in TEXT_PATHS:
    chars.update(ch for ch in path.read_text(encoding="utf-8") if ch.isprintable())

font = TTFont(SOURCE)
subsetter = Subsetter()
subsetter.populate(text="".join(sorted(chars)))
subsetter.subset(font)
OUTPUT.parent.mkdir(parents=True, exist_ok=True)
font.save(OUTPUT)
print(f"wrote {OUTPUT} ({OUTPUT.stat().st_size} bytes, {len(chars)} chars)")
