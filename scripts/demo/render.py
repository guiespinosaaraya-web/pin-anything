"""
Render docs/demo/cast.json (made by record.mts) as an animated terminal GIF,
docs/demo/demo.gif. Needs Pillow and a monospace font (JetBrains Mono or DejaVu Sans Mono).

    python3 scripts/demo/render.py
"""
import json
import re
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
CAST = ROOT / "docs" / "demo" / "cast.json"
OUT = ROOT / "docs" / "demo" / "demo.gif"

COLS, ROWS = 84, 24
FONT_SIZE = 15
LINE_H = 21
PAD_X, PAD_Y, BAR_H = 20, 14, 34

BG = (13, 17, 23)
BAR = (22, 27, 34)
FG = (201, 209, 217)
DIM = (125, 133, 144)
GREEN = (63, 185, 80)
RED = (248, 81, 73)
YELLOW = (210, 153, 34)
CYAN = (121, 192, 255)
WHITE = (240, 246, 252)

FONT_DIRS = ["/usr/share/fonts/truetype/jetbrains-mono", "/usr/share/fonts/truetype/dejavu", "/Library/Fonts", "C:/Windows/Fonts"]


def font(names):
    for d in FONT_DIRS:
        for n in names:
            p = Path(d) / n
            if p.exists():
                return ImageFont.truetype(str(p), FONT_SIZE)
    raise SystemExit("no monospace font found: install JetBrains Mono or DejaVu Sans Mono")


REGULAR = font(["JetBrainsMono-Regular.ttf", "DejaVuSansMono.ttf"])
BOLD = font(["JetBrainsMono-Bold.ttf", "DejaVuSansMono-Bold.ttf"])
CHAR_W = REGULAR.getlength("M")
# Show `=>` as typed, not as an arrow (needs Pillow built with libraqm; skipped otherwise).
NO_LIGATURES = {"features": ["-liga", "-calt"]} if ImageFont.core.HAVE_RAQM else {}
WIDTH = int(PAD_X * 2 + CHAR_W * COLS)
HEIGHT = BAR_H + PAD_Y * 2 + LINE_H * ROWS


def spans_for_output(line):
    """Colour one output line: a list of (text, colour, bold)."""
    m = re.match(r"^(ok|changed|missing|failed|captured)(\s+)(.*)$", line)
    if m:
        word, gap, rest = m.groups()
        colour = {"ok": GREEN, "captured": GREEN, "changed": YELLOW, "missing": YELLOW, "failed": RED}[word]
        return [(word, colour, word != "ok" and word != "captured"), (gap + rest, FG if word != "ok" else DIM, False)]
    if line.startswith("  ~ "):
        return [(line, YELLOW, True)]
    if line.startswith("@@"):
        return [(line, CYAN, False)]
    if line.startswith("-"):
        return [(line, RED, False)]
    if line.startswith("+"):
        return [(line, GREEN, False)]
    if line.startswith("note:") or line.startswith("If a change") or line.startswith("Next:"):
        return [(line, DIM, False)]
    if re.match(r"^\d+ (unchanged|captured)", line):
        bad = re.search(r"[1-9]\d* (changed|missing|failed)", line)
        return [(line, YELLOW if bad else GREEN, True)]
    return [(line, FG, False)]


def wrap(spans):
    """Cut a coloured line to the terminal width (no wrapping: long lines are clipped)."""
    out, used = [], 0
    for text, colour, bold in spans:
        room = COLS - used
        if room <= 0:
            break
        out.append((text[:room], colour, bold))
        used += len(text[:room])
    return out


def draw(lines, cursor=None):
    img = Image.new("RGB", (WIDTH, HEIGHT), BG)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, WIDTH, BAR_H], fill=BAR)
    for i, c in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        d.ellipse([16 + i * 22, 11, 28 + i * 22, 23], fill=c)
    title = "~/shop-api"
    d.text(((WIDTH - REGULAR.getlength(title)) / 2, 8), title, font=REGULAR, fill=DIM)
    visible = lines[-ROWS:]
    for row, spans in enumerate(visible):
        x = PAD_X
        y = BAR_H + PAD_Y + row * LINE_H
        for text, colour, bold in spans:
            d.text((x, y), text, font=BOLD if bold else REGULAR, fill=colour, **NO_LIGATURES)
            x += CHAR_W * len(text)
    if cursor is not None:
        row = len(visible) - 1
        x = PAD_X + CHAR_W * cursor
        y = BAR_H + PAD_Y + row * LINE_H
        d.rectangle([x, y + 2, x + CHAR_W - 1, y + LINE_H - 3], fill=FG)
    return img


def main():
    cast = json.loads(CAST.read_text(encoding="utf-8"))
    frames, durations = [], []
    lines = []

    def frame(ms, cursor=None):
        frames.append(draw(lines, cursor))
        durations.append(ms)

    frame(600)
    for step in cast["steps"]:
        if "comment" in step:
            lines.append(wrap([(step["comment"], DIM, False)]))
            frame(900)
            continue
        prompt = [("$ ", GREEN, True)]
        typed = ""
        lines.append(wrap(prompt))
        frame(300, cursor=2)
        cmd = step["command"]
        for i in range(0, len(cmd), 2):
            typed = cmd[: i + 2]
            lines[-1] = wrap(prompt + [(typed, WHITE, True)])
            frame(45, cursor=2 + len(typed))
        frame(350, cursor=2 + len(cmd))
        out = step["output"].split("\n") if step["output"] else []
        slow = cmd.startswith("pin capture")
        if not slow:
            frame(500 if cmd.startswith("pin check") else 200)
        for line in out:
            lines.append(wrap(spans_for_output(line)))
            if slow:
                frame(90)
        if not slow:
            frame(10)
        frame(1400)
    lines.append(wrap([("$ ", GREEN, True)]))
    frame(5000, cursor=2)

    # Smaller file: one shared palette for every frame.
    palette = frames[-1].quantize(colors=64, method=Image.Quantize.MEDIANCUT)
    paletted = [f.quantize(palette=palette, dither=Image.Dither.NONE) for f in frames]
    paletted[0].save(OUT, save_all=True, append_images=paletted[1:], duration=durations, loop=0, optimize=True, disposal=1)
    print(f"wrote {OUT.relative_to(ROOT)}: {len(frames)} frames, {sum(durations) / 1000:.1f} s, {OUT.stat().st_size // 1024} KiB")


if __name__ == "__main__":
    main()
