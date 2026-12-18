#!/usr/bin/env python3
"""Generate crisp anti-aliased PWA app icons for Windows, macOS, Android, and iOS."""

from __future__ import annotations

from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ICONS_DIR = ROOT / "icons"

BG_TEAL = (22, 78, 86, 255)        # #164e56
BG_TEAL_DARK = (15, 58, 64, 255)   # #0f3a40
IVORY = (246, 244, 239, 255)       # #f6f4ef
PAPER_SHADE = (226, 221, 211, 255) # #e2ddd3
GOLD = (216, 178, 104, 255)        # #d8b268


def render_icon(size: int, maskable: bool = False) -> Image.Image:
    # Draw at 4x resolution for crisp anti-aliasing
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), BG_TEAL)
    draw = ImageDraw.Draw(img)

    # Subtle bottom-right depth accent rectangle (full-bleed opaque for iOS & maskable)
    draw.rectangle([0, int(s * 0.62), s, s], fill=BG_TEAL_DARK)

    # Safe area inset: maskable needs >= 10% margin on every side (we use 18% padding)
    pad = int(s * (0.20 if maskable else 0.14))
    inner = s - pad * 2
    cx = s // 2
    cy = s // 2

    # Open book / Bible silhouette
    book_w = int(inner * 0.92)
    book_h = int(inner * 0.72)
    left = cx - book_w // 2
    right = cx + book_w // 2
    top = cy - book_h // 2 + int(inner * 0.03)
    bottom = top + book_h
    spine_gap = max(4, int(inner * 0.025))
    radius = max(8, int(inner * 0.06))

    # Book cover backing (gold edge)
    cover_pad = max(6, int(inner * 0.035))
    draw.rounded_rectangle(
        [left - cover_pad, top - cover_pad // 2, right + cover_pad, bottom + cover_pad],
        radius=radius + cover_pad // 2,
        fill=GOLD,
    )

    # Left page
    draw.rounded_rectangle(
        [left, top, cx - spine_gap // 2, bottom],
        radius=radius,
        fill=IVORY,
    )
    # Right page
    draw.rounded_rectangle(
        [cx + spine_gap // 2, top, right, bottom],
        radius=radius,
        fill=IVORY,
    )

    # Center spine crease
    draw.rectangle([cx - spine_gap // 2, top, cx + spine_gap // 2, bottom], fill=PAPER_SHADE)

    # Subtle text lines on left page
    line_x1 = left + int(book_w * 0.09)
    line_x2 = cx - spine_gap - int(book_w * 0.08)
    line_h = max(4, int(inner * 0.032))
    for i in range(4):
        ly = top + int(book_h * (0.22 + i * 0.16))
        end_x = line_x2 if i < 3 else int(line_x1 + (line_x2 - line_x1) * 0.68)
        draw.rounded_rectangle([line_x1, ly, end_x, ly + line_h], radius=line_h // 2, fill=PAPER_SHADE)

    # Clean check-mark / emblem on right page (representing quiz + verification)
    rx_mid = (cx + spine_gap // 2 + right) // 2
    ry_mid = (top + bottom) // 2
    chk_w = int(book_w * 0.16)
    stroke = max(6, int(inner * 0.055))
    p1 = (rx_mid - int(chk_w * 0.65), ry_mid + int(chk_w * 0.05))
    p2 = (rx_mid - int(chk_w * 0.12), ry_mid + int(chk_w * 0.58))
    p3 = (rx_mid + int(chk_w * 0.72), ry_mid - int(chk_w * 0.45))
    draw.line([p1, p2, p3], fill=BG_TEAL, width=stroke, joint="curve")

    # Small ribbon bookmark at top of spine
    rib_w = max(8, int(inner * 0.07))
    rib_h = int(book_h * 0.28)
    draw.polygon(
        [
            (cx - rib_w // 2, top - cover_pad // 2),
            (cx + rib_w // 2, top - cover_pad // 2),
            (cx + rib_w // 2, top + rib_h),
            (cx, top + rib_h - rib_w // 2),
            (cx - rib_w // 2, top + rib_h),
        ],
        fill=GOLD,
    )

    return img.resize((size, size), Image.Resampling.LANCZOS).convert("RGB")


def main() -> None:
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    specs = [
        ("icon-180.png", 180, False),
        ("icon-192.png", 192, False),
        ("icon-512.png", 512, False),
        ("icon-maskable-512.png", 512, True),
    ]
    for name, sz, maskable in specs:
        out = ICONS_DIR / name
        render_icon(sz, maskable=maskable).save(out, format="PNG", optimize=True)
        print(f"Generated {out} ({sz}x{sz}, maskable={maskable})")

    svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#164e56"/>
  <rect x="0" y="40" width="64" height="24" rx="0" fill="#0f3a40" opacity="0.65"/>
  <rect x="9" y="16" width="46" height="34" rx="5" fill="#d8b268"/>
  <rect x="11" y="18" width="20" height="29" rx="3" fill="#f6f4ef"/>
  <rect x="33" y="18" width="20" height="29" rx="3" fill="#f6f4ef"/>
  <path d="M15 25h12M15 30h12M15 35h9" stroke="#d5cfc3" stroke-width="2.2" stroke-linecap="round"/>
  <path d="M38 33l3.5 3.8L48.5 28" fill="none" stroke="#164e56" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M30 16h4v10l-2-2-2 2z" fill="#d8b268"/>
</svg>
"""
    (ICONS_DIR / "icon.svg").write_text(svg, encoding="utf-8")
    print(f"Generated {ICONS_DIR / 'icon.svg'}")


if __name__ == "__main__":
    main()
