"""Generate small hover clips from the normalized videos, without touching originals."""
import os
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from video import videos, probe


def preview(source):
    dest = videos / "previews" / source.name
    if dest.exists() and dest.stat().st_mtime_ns >= source.stat().st_mtime_ns:
        return
    dest.parent.mkdir(exist_ok=True)
    duration = float(probe(source)["format"]["duration"])
    start = min(10, max(0, duration - 12))
    with TemporaryDirectory(dir=dest.parent) as temp:
        output = Path(temp) / source.name
        subprocess.run([
            "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-ss", str(start), "-i", str(source),
            "-t", "12", "-map", "0:v:0", "-map", "0:a:0", "-map_metadata", "-1",
            "-vf", "fps=20,scale=384:-2", "-c:v", "libx264", "-preset", "fast",
            "-pix_fmt", "yuv420p", "-b:v", "300k", "-maxrate", "400k", "-bufsize", "600k",
            "-c:a", "aac", "-b:a", "64k", "-ac", "2", "-movflags", "+faststart", str(output)
        ], check=True)
        output.replace(dest)
    print(f"{source.stem}: {dest.stat().st_size // 1024} KiB", flush=True)


if __name__ == "__main__":
    track = os.environ.get("TRACK")
    if track and not re.fullmatch(r"[a-zA-Z0-9_-]{1,90}", track):
        sys.exit("Укажи TRACK с ID трека")
    files = [videos / (track + ".mp4")] if track else sorted(videos.glob("*.mp4"))
    if not files:
        sys.exit("Сначала подготовь видео")
    for file in files:
        preview(file)
