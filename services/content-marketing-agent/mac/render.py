import math
import subprocess
import textwrap
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

WIDTH, HEIGHT, FPS = 1080, 1920, 30


def ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", *args], check=True)


def caption_image(text: str, path: str) -> None:
    image = Image.new("RGBA", (WIDTH, HEIGHT), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(size=56)
    body = "\n".join(textwrap.wrap(text, 32))
    at = (WIDTH / 2, HEIGHT * 0.72)
    left, top, right, bottom = draw.multiline_textbbox(at, body, font=font, anchor="ma", align="center")
    draw.rounded_rectangle((left - 30, top - 24, right + 30, bottom + 24), 24, fill=(0, 0, 0, 170))
    draw.multiline_text(at, body, font=font, fill="white", anchor="ma", align="center")
    image.save(path)


class Renderer:
    def __init__(self, photos_dir: str):
        self.photos = sorted(p for p in Path(photos_dir).iterdir()
                             if p.suffix.lower() in {".jpg", ".jpeg", ".png"})
        if not self.photos:
            raise ValueError(f"add at least one .jpg or .png to {photos_dir}/")

    def render(self, scenes: list[dict], out_dir: str) -> str:
        clips = []
        for i, scene in enumerate(scenes):
            caption = f"{out_dir}/caption_{i + 1:02}.png"
            clip = f"clip_{i + 1:02}.mp4"
            caption_image(scene["narration"], caption)
            frames = math.ceil(scene["seconds"] * FPS)
            video = (
                f"[0:v]scale={WIDTH * 2}:{HEIGHT * 2}:force_original_aspect_ratio=increase,"
                f"crop={WIDTH * 2}:{HEIGHT * 2},"
                f"zoompan=z='min(zoom+0.0008,1.2)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'"
                f":d={frames}:s={WIDTH}x{HEIGHT}:fps={FPS}[photo];"
                f"[photo][1:v]overlay,format=yuv420p[v]"
            )
            ffmpeg("-i", str(self.photos[i % len(self.photos)]), "-i", caption, "-i", scene["audio"],
                   "-filter_complex", video, "-map", "[v]", "-map", "2:a",
                   "-c:v", "libx264", "-c:a", "aac", "-ar", "44100", "-t", str(frames / FPS),
                   f"{out_dir}/{clip}")
            clips.append(clip)

        listing = f"{out_dir}/clips.txt"
        Path(listing).write_text("".join(f"file '{c}'\n" for c in clips))
        final = f"{out_dir}/final.mp4"
        ffmpeg("-f", "concat", "-safe", "0", "-i", listing, "-c", "copy", final)
        return final