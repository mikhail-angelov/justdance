"""Trim a timed MP4 in place, then serve that same file via the local video library."""
import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

root = Path(__file__).resolve().parents[1]
videos = Path(os.environ.get("MOVE_DATA") or Path.home()/".local/share/move-party") / "videos"


def youtube_id(source, supplied=""):
    ids = set(re.findall(r"\[([a-zA-Z0-9_-]{11})\]", source.stem))
    if len(ids) > 1:
        raise ValueError(f"{source.name}: в имени несколько YouTube ID")
    found = next(iter(ids), "")
    if found and supplied and found != supplied:
        raise ValueError(f"{source.name}: YouTube ID {found} не совпадает с {supplied}")
    return found or supplied


def probe(path):
    return json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries",
        "stream=codec_name,width,height,duration:format=duration:format_tags=comment",
        "-of", "json", str(path)]))


def marker(song):
    return f"MOVE! {song['id']} start={song['start']:g} duration={song['duration']:g}"


def trimmed(song, info):
    comment = info["format"].get("tags", {}).get("comment", "")
    if comment.startswith("MOVE! ") and comment != marker(song):
        raise ValueError("Разметка изменилась. Для повторной обрезки нужен исходный файл.")
    return comment == marker(song)


def normalize(song, source):
    source = source.resolve(strict=True)
    if source.suffix.lower() != ".mp4":
        raise ValueError("Для нормализации на месте нужен MP4")
    start, duration = song["start"], song["duration"]
    info = probe(source)
    if not trimmed(song, info):
        if start < 0 or duration <= 0 or start + duration > float(info["format"]["duration"]) + .05:
            raise ValueError("Границы танца выходят за пределы исходного ролика")
        encoder = (["-c:v", "h264_videotoolbox", "-b:v", "2600k"] if sys.platform == "darwin"
                   else ["-c:v", "libx264", "-preset", "medium", "-crf", "21"])
        with TemporaryDirectory(dir=source.parent) as temp:
            encoded = Path(temp) / "video.mp4"
            subprocess.run([
                "ffmpeg", "-v", "error", "-xerror", "-ss", str(start), "-i", str(source),
                "-t", str(duration), "-map", "0:v:0", "-map", "0:a:0", "-map_metadata", "-1",
                "-map_chapters", "-1", "-metadata", "comment=" + marker(song),
                # Hold the first frame when the video stream starts after the audio.
                "-vf", "fps=30:start_time=0,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
                *encoder, "-maxrate", "4M", "-bufsize", "8M", "-pix_fmt", "yuv420p", "-g", "60",
                "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart", str(encoded)
            ], check=True)
            result = probe(encoded)
            video, audio = result["streams"]
            if (not trimmed(song, result) or video["codec_name"] != "h264" or video["height"] > 720
                    or audio["codec_name"] != "aac" or any(abs(float(s["duration"])-duration) > .1
                                                          for s in (video, audio))):
                raise ValueError(f"{source.name}: проверка MP4 не прошла")
            encoded.chmod(source.stat().st_mode & 0o777)
            encoded.replace(source)

    videos.mkdir(parents=True, exist_ok=True)
    link = videos / (song["id"] + ".mp4")
    if link.resolve() != source:
        with TemporaryDirectory(dir=videos) as temp:
            staged = Path(temp) / link.name
            staged.symlink_to(source)
            staged.replace(link)
    print(f"{song['id']}: {duration:g}s, {source.stat().st_size/1024**2:.1f} MiB", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("track")
    parser.add_argument("video", type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,90}", args.track):
        parser.error("Укажи TRACK с ID трека")
    song = next((s for s in json.loads((root / "songs.json").read_text()) if s["id"] == args.track), None)
    if not song:
        file = root / "outbox" / args.track / "song.json"
        if not file.is_file():
            parser.error("Сначала подготовь трек с помощью make process")
        song = json.loads(file.read_text())
    if song["id"] != args.track:
        parser.error("ID трека не совпадает с данными пакета")
    source = args.video.resolve(strict=True)
    if song.get("youtube") and (youtube_id(source) or args.video.stem) != song["youtube"]:
        parser.error(f"Ожидается исходник с YouTube ID {song['youtube']}")
    normalize(song, source)
