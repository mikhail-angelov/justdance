"""Build a single deployable directory per video. Run with make process."""
import argparse
import json
import re
import shutil
import subprocess
from pathlib import Path
from urllib.parse import urlparse, parse_qs

from track import process, root
from video import normalize, probe, trimmed, youtube_id

parser = argparse.ArgumentParser()
parser.add_argument("video", type=Path, nargs="?")
parser.add_argument("--cover", type=Path)
parser.add_argument("--title")
parser.add_argument("--fitness", action="store_true", help="Показать ролик в разделе «Фитнес»")
parser.add_argument("--artist", default="")
parser.add_argument("--youtube")
parser.add_argument("--rutube")
parser.add_argument("--start", default=0, type=float)
parser.add_argument("--rutube-start", type=float)
parser.add_argument("--duration", type=float)
parser.add_argument("--coaches", type=int, default=1, choices=range(1, 7))
parser.add_argument("--id")
parser.add_argument("--poster", type=float)
parser.add_argument("--hud", nargs="+", help="Зоны интерфейса x1,y1,x2,y2 в кадре 306 × 172")
args = parser.parse_args()
videos = [args.video] if args.video else sorted(p for p in (root/"inbox").iterdir()
    if p.suffix.lower() in {".mp4",".mov",".webm",".mkv"})
if not videos:
    parser.error("Положи видео в inbox/ или укажи VIDEO")
if len(videos) > 1 and (args.id or args.youtube or args.rutube or args.cover or args.title):
    parser.error("Для параметров отдельного трека укажи VIDEO")

catalog = json.loads((root / "songs.json").read_text())
seen = set()
for video in videos:
    yt = ""
    if args.youtube:
        link = urlparse(args.youtube)
        yt = parse_qs(link.query).get("v",[link.path.rstrip("/").split("/")[-1]])[0]
    try:
        yt = youtube_id(video, yt)
    except ValueError as error:
        parser.error(str(error))
    rutube_match = re.search(r"\[([a-fA-F0-9]{32})\]", video.stem)
    ru = rutube_match[1].lower() if rutube_match else ""
    if args.rutube:
        link = urlparse(args.rutube)
        if "/private/" in link.path or "p" in parse_qs(link.query, keep_blank_values=True):
            parser.error("Приватную ссылку Rutube добавь через админку. Для обработки укажи ID видео без ключа.")
        ru = link.path.rstrip("/").split("/")[-1].lower()
    if not (yt or ru or args.id) or (yt and not re.fullmatch(r"[\w-]{11}",yt,re.ASCII)) or (ru and not re.fullmatch("[0-9a-f]{32}",ru)):
        parser.error(f"{video.name}: проверь --id, --youtube или --rutube")
    name = args.id or ("yt-"+yt if yt else "ru-"+ru)
    if not re.fullmatch("[a-zA-Z0-9_-]{1,90}", name):
        parser.error("Недопустимый ID")
    if yt:
        if yt in seen:
            print(f"{video.name}: YouTube ID {yt} уже обработан в этой партии, пропускаю")
            continue
        existing = next((s for s in catalog if s.get("youtube") == yt), None)
        if existing and not args.id:
            print(f"{yt} уже есть в каталоге, пропускаю. Для пересчёта укажи --id {existing['id']}")
            continue
        if existing and existing["id"] != name:
            parser.error(f"{yt} уже есть в каталоге. Для пересчёта укажи --id {existing['id']}")
        if any(s["id"] == name and s.get("youtube") != yt for s in catalog):
            parser.error(f"{name}: в каталоге указан другой YouTube ID")
        seen.add(yt)
    info = probe(video)
    length = float(info["format"]["duration"])
    duration = args.duration or int(length - args.start)
    title = args.title or video.stem.split("[")[0].strip(" -") or name
    song = dict(id=name, title=title, artist=args.artist, youtube=yt, rutube=ru, start=args.start,
                rutubeStart=args.start if args.rutube_start is None else args.rutube_start,
                duration=duration, coaches=args.coaches, poster=args.poster if args.poster is not None else min(20,duration/2))
    if args.fitness:
        song["fitness"] = True
    if not 0 <= song["poster"] < duration:
        parser.error("Время обложки должно быть внутри танца")
    if not trimmed(song, info) and (args.start < 0 or duration < 1 or args.start+duration>length+.05):
        parser.error("Проверь время старта и длительность")
    image = args.cover or next((p for p in video.parent.glob("*") if p.stem==video.stem and
                                 p.suffix.lower() in {".jpeg",".jpg",".png",".webp"}),None)
    output = root / "outbox" / name
    output.mkdir(parents=True, exist_ok=True)
    staged = output / "video.mp4"
    if staged.resolve() == video.resolve():
        parser.error("Укажи исходное видео вне outbox")
    (output / "song.json").unlink(missing_ok=True)
    shutil.copyfile(video, staged)
    normalize(song, staged)
    if args.hud:
        subprocess.run(["make", "local/batch/yolo11n-seg.onnx"], cwd=root, check=True)
        subprocess.run(["uv", "run", "--python", "3.12", "scripts/clean.py", name,
                        "--input", str(staged), "--hud", *args.hud], cwd=root, check=True)
    process(song, staged, output, image)
    print(f"Для публикации выполни make publish-track TRACK={name}")
