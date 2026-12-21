# Vanya – EMI reminder video (Hindi)

| File | What it is |
|---|---|
| `out/vanya_emi_reminder.mp4` | Final 9:16 video (720x1280, 27 s) with voice-over, captions and a logo area |
| `assets/portrait.png` | AI-generated portrait of a **fictional** assistant, not a real employee |
| `assets/voice_take1.mp3`, `voice_take2.mp3` | ElevenLabs Hindi voice ("Vidya – Professional Bank Customer Care"). The video uses take 2 |
| `compose.py` | Rebuilds the video. Captions are timed from the ElevenLabs word timestamps |

## Add the official logo
Get the approved logo PNG (transparent background works best) from the brand team, then run:

```bash
python3 compose.py --logo path/to/official_logo.png
```

## Make it a real talking head (lip-sync)
The ElevenLabs flow "Vanya EMI reminder video (Hindi)" already has the portrait and voice on it.
On a paid ElevenLabs plan, run `bytedance-omnihuman-v1.5` (image + audio → talking head), download the MP4, then run:

```bash
python3 compose.py --logo official_logo.png --avatar vanya_lipsync.mp4
```

## Script as spoken (Devanagari sent to TTS)
Typo fixed: "sampark **kame**" → "sampark **karne**".

## HeyGen version (talking head)
- `out/vanya_emi_reminder_heygen.mp4`: HeyGen lip-sync of `assets/portrait.png` to the ElevenLabs Hindi voice, with the logo and captions added by `compose.py`
- `out/vanya_emi_reminder.srt`: separate subtitle file
- `assets/bajaj_logo.png`: logo from bajajfinserv.in (white artwork, so it sits on a brand-blue card)
- The HeyGen Free plan renders at 720p with a HeyGen watermark. A paid plan removes it: render again, then run
  `python3 compose.py --avatar heygen.mp4 --audio heygen.mp4 --logo assets/bajaj_logo.png --out out/final.mp4`
