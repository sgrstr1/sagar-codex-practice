"""
Compose the "Vanya" EMI-reminder video.

Inputs  : assets/portrait.png (AI-generated, fictional person)
          assets/voice_take2.mp3 (ElevenLabs Hindi voice-over)
          --logo <png>  official logo file supplied by the brand team (optional;
                        a neutral placeholder is drawn when omitted)
          --avatar <mp4> optional lip-synced talking-head clip (e.g. made later on
                        a paid ElevenLabs plan); replaces the still portrait
Output  : out/vanya_emi_reminder.mp4  (720x1280, 25 fps, H.264 + AAC)

          --captions <srt> optional subtitle file with timings for a different
                        audio track (e.g. the Canva-generated voice)

Usage   : python3 compose.py --logo path/to/official_logo.png
"""
import argparse
import math
import subprocess
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).parent
W, H, FPS = 720, 1280, 25
TAIL_SECS = 1.0  # hold after the last word

# Caption segments, timed from the ElevenLabs word timestamps of take 2.
CAPTIONS = [
    (0.00, 4.48, "Namaskar, main Vanya, Bajaj Finance ki virtual assistant."),
    (4.52, 9.60, "Humne aapse call ke through sampark karne ki koshish ki, lekin aapse baat nahi ho paayi."),
    (9.64, 15.36, "Yeh call aapki pending EMI ke sambandh mein tha, jiska payment abhi tak receive nahi hua hai."),
    (15.44, 21.04, "Aapse request hai ki bina kisi aur delay ke apni pending EMI ka payment complete karein."),
    (21.12, 25.12, "Aap Bajaj Finserv App ke through aasani se payment kar sakte hain."),
    (25.20, 27.00, "Dhanyavaad!"),
]

FONT_BOLD = "/usr/share/fonts/opentype/inter/Inter-SemiBold.otf"
FONT_REG = "/usr/share/fonts/opentype/inter/Inter-Regular.otf"


def find_font(path_hint: str, size: int) -> ImageFont.FreeTypeFont:
    """Load Inter if present, else fall back to DejaVu Sans."""
    for p in (path_hint, *map(str, Path("/usr/share/fonts").rglob(Path(path_hint).name))):
        try:
            return ImageFont.truetype(p, size)
        except OSError:
            continue
    return ImageFont.truetype("DejaVuSans.ttf", size)


def audio_duration(path: Path) -> float:
    out = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=nw=1:nk=1", str(path)], text=True)
    return float(out.strip())


def wrap(draw, text, font, max_w):
    words, lines, line = text.split(), [], ""
    for w in words:
        trial = f"{line} {w}".strip()
        if draw.textlength(trial, font=font) <= max_w:
            line = trial
        else:
            lines.append(line)
            line = w
    lines.append(line)
    return lines


def build_header(logo_path: Path | None) -> Image.Image:
    """White rounded card at the top holding the logo (or a placeholder)."""
    card_w, card_h = 440, 130
    card = Image.new("RGBA", (card_w, card_h), (0, 0, 0, 0))
    d = ImageDraw.Draw(card)
    d.rounded_rectangle((0, 0, card_w - 1, card_h - 1), radius=24, fill=(255, 255, 255, 240))
    if logo_path and logo_path.exists():
        # The official logo is white artwork on transparency, made for a brand-blue
        # background, so place it edge-to-edge on a blue card with rounded corners.
        logo = Image.open(logo_path).convert("RGBA")
        lw = 400
        lh = round(logo.height * lw / logo.width)
        logo = logo.resize((lw, lh), Image.LANCZOS)
        card = Image.new("RGBA", (lw, lh), (0, 47, 108, 255))
        card.alpha_composite(logo)
        mask = Image.new("L", (lw, lh), 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, lw - 1, lh - 1), radius=18, fill=255)
        card.putalpha(mask)
        return card
    else:
        d.rounded_rectangle((20, 16, card_w - 21, card_h - 17), radius=14,
                            outline=(0, 82, 155), width=3)
        f = find_font(FONT_BOLD, 30)
        msg = "OFFICIAL LOGO HERE"
        tw = d.textlength(msg, font=f)
        d.text(((card_w - tw) / 2, card_h / 2 - 18), msg, font=f, fill=(0, 82, 155))
    return card


def caption_panel(text: str) -> Image.Image:
    font = find_font(FONT_BOLD, 34)
    tmp = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    lines = wrap(tmp, text, font, W - 120)
    line_h = 46
    panel_h = line_h * len(lines) + 40
    panel = Image.new("RGBA", (W - 60, panel_h), (0, 0, 0, 0))
    d = ImageDraw.Draw(panel)
    d.rounded_rectangle((0, 0, panel.width - 1, panel_h - 1), radius=22, fill=(0, 40, 85, 215))
    for i, ln in enumerate(lines):
        tw = d.textlength(ln, font=font)
        d.text(((panel.width - tw) / 2, 18 + i * line_h), ln, font=font, fill=(255, 255, 255))
    return panel


def name_tag() -> Image.Image:
    f1, f2 = find_font(FONT_BOLD, 28), find_font(FONT_REG, 20)
    tag = Image.new("RGBA", (300, 78), (0, 0, 0, 0))
    d = ImageDraw.Draw(tag)
    d.rounded_rectangle((0, 0, 299, 77), radius=16, fill=(255, 255, 255, 230))
    d.rectangle((0, 12, 6, 65), fill=(0, 114, 206))
    d.text((22, 8), "Vanya", font=f1, fill=(0, 40, 85))
    d.text((22, 44), "Virtual Assistant", font=f2, fill=(70, 80, 95))
    return tag


def load_srt(path: Path) -> list[tuple[float, float, str]]:
    """Parse a simple SRT file into (start_s, end_s, text) cues."""
    def secs(ts: str) -> float:
        h, m, rest = ts.strip().split(":")
        sec, ms = rest.split(",")
        return int(h) * 3600 + int(m) * 60 + int(sec) + int(ms) / 1000

    cues = []
    for block in path.read_text(encoding="utf-8").strip().split("\n\n"):
        lines = block.strip().splitlines()
        start, end = lines[1].split("-->")
        cues.append((secs(start), secs(end), " ".join(lines[2:])))
    return cues


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--logo", type=Path, default=None)
    ap.add_argument("--avatar", type=Path, default=None,
                    help="optional lip-synced MP4 to use instead of the still portrait")
    ap.add_argument("--audio", type=Path, default=ROOT / "assets/voice_take2.mp3")
    ap.add_argument("--out", type=Path, default=ROOT / "out/vanya_emi_reminder.mp4")
    ap.add_argument("--captions", type=Path, default=None,
                    help="optional .srt file whose cues replace the built-in CAPTIONS timings")
    args = ap.parse_args()
    args.out.parent.mkdir(parents=True, exist_ok=True)

    dur = audio_duration(args.audio) + TAIL_SECS
    n_frames = math.ceil(dur * FPS)

    header = build_header(args.logo)
    tag = name_tag()
    cues = load_srt(args.captions) if args.captions else CAPTIONS
    panels = [(s, e, caption_panel(t)) for s, e, t in cues]
    portrait = Image.open(ROOT / "assets/portrait.png").convert("RGB").resize((W, H), Image.LANCZOS)

    # Optional avatar video: decode frames through ffmpeg.
    avatar_proc = None
    if args.avatar:
        avatar_proc = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-i", str(args.avatar), "-vf",
             f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},fps={FPS}",
             "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)

    enc = subprocess.Popen(
        ["ffmpeg", "-y", "-v", "error",
         "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
         "-i", str(args.audio),
         "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-preset", "medium", "-crf", "20",
         "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-t", f"{dur:.2f}",
         "-movflags", "+faststart", str(args.out)],
        stdin=subprocess.PIPE)

    last_frame = None
    for i in range(n_frames):
        t = i / FPS
        if avatar_proc:
            raw = avatar_proc.stdout.read(W * H * 3)
            if len(raw) == W * H * 3:
                last_frame = Image.frombytes("RGB", (W, H), raw)
            base = (last_frame or portrait).copy()
        else:
            # Slow push-in (Ken Burns) + slight sway so the still image feels alive.
            z = 1.04 + 0.06 * (t / dur)
            dx = 6 * math.sin(2 * math.pi * t / 7.0)
            dy = 4 * math.sin(2 * math.pi * t / 5.0)
            cw, ch = W / z, H / z
            x0 = (W - cw) / 2 + dx
            y0 = (H - ch) / 2 + dy + 20 * (t / dur)  # drift towards the face
            x0 = min(max(0.0, x0), W - cw)  # keep the crop inside the image
            y0 = min(max(0.0, y0), H - ch)
            base = portrait.resize((W, H), Image.BICUBIC,
                                   box=(x0, y0, x0 + cw, y0 + ch))
        frame = base.convert("RGBA")

        # Top logo card, fades in during the first 0.6 s.
        a = min(1.0, t / 0.6)
        hdr = header.copy()
        hdr.putalpha(hdr.getchannel("A").point(lambda v: int(v * a)))
        frame.alpha_composite(hdr, ((W - header.width) // 2, 60))

        # Name tag above the caption area.
        if t >= 0.3:
            frame.alpha_composite(tag, (30, H - 420))

        # Active caption, with a short fade in/out.
        for s, e, p in panels:
            if s - 0.05 <= t <= e + 0.15:
                fade = min(1.0, (t - s + 0.05) / 0.2, (e + 0.15 - t) / 0.2)
                pp = p.copy()
                pp.putalpha(pp.getchannel("A").point(lambda v: int(v * max(0, fade))))
                frame.alpha_composite(pp, (30, H - 320))
                break

        enc.stdin.write(frame.convert("RGB").tobytes())

    enc.stdin.close()
    enc.wait()
    if avatar_proc:
        avatar_proc.kill()
    print(f"wrote {args.out} ({dur:.1f}s, {n_frames} frames)")


if __name__ == "__main__":
    main()
