"""Publish normalized MP4s and their previews. The server needs only the public manifest."""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from tempfile import NamedTemporaryFile
from urllib.parse import quote

from video import probe, root, trimmed, videos


origin = os.environ.get("R2_PUBLIC_URL", "").rstrip("/")
bucket = os.environ.get("R2_BUCKET", "")
account = os.environ.get("R2_ACCOUNT_ID", "")
profile = os.environ.get("R2_PROFILE") or "move-r2"
manifest = videos / "r2.json"
site = "https://" + os.environ.get("SITE_DOMAIN", "")


def s3(operation, *args):
    command = ["aws", "--profile", profile, "--region", "auto", "--output", "json",
               "--endpoint-url", f"https://{account}.r2.cloudflarestorage.com",
               "s3api", operation, "--bucket", bucket, *args]
    env = dict(os.environ, AWS_PAGER="", AWS_REQUEST_CHECKSUM_CALCULATION="when_required")
    return json.loads(subprocess.check_output(command, env=env))


def checksum(path):
    digest = hashlib.md5()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verified(url, size, digest):
    headers = subprocess.check_output([
        "curl", "-sS", "--max-time", "20", "--retry", "2", "--range", "0-0",
        "-H", "Origin: " + site, "-D", "-", "-o", os.devnull, "-w", "%{http_code}", url
    ], text=True).splitlines()
    status = headers[-1]
    if status == "404":
        return False
    fields = {k.lower(): v.strip() for k, v in (line.split(":", 1) for line in headers if ":" in line)}
    if (status != "206" or fields.get("content-range") != f"bytes 0-0/{size}" or
            fields.get("etag") != f'"{digest}"' or
            fields.get("access-control-allow-origin") not in (site, "*") or
            not fields.get("content-type", "").startswith("video/mp4")):
        sys.exit(f"Проверка {url} не прошла (HTTP {status}). Проверь файл, CORS и публичный адрес.")
    return True


def publish(path, objects):
    digest = checksum(path)
    size = path.stat().st_size
    key = f"videos/{path.relative_to(videos).with_suffix('')}-{digest}.mp4"
    if objects is not None:
        if (digest, size) in objects:
            key = objects[digest, size]
        else:
            print(f"Загружаю {path.name} ({size / 1e6:.2f} МБ)", flush=True)
            s3("put-object", "--key", key, "--body", str(path.resolve()), "--if-none-match", "*",
               "--content-type", "video/mp4", "--cache-control", "public, max-age=31536000, immutable")
            objects[digest, size] = key
    candidates = [key]
    if objects is None and path.parent == videos:
        candidates.append("videos/" + path.resolve().name)
    for candidate in candidates:
        url = origin + "/" + quote(candidate) + f"?v={size}-{digest}"
        if verified(url, size, digest):
            return url
    if objects is not None:
        sys.exit(f"Объект не доступен через {origin}. Проверь R2_PUBLIC_URL.")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="Только проверить публичные файлы")
    check = parser.parse_args().check
    if not re.fullmatch(r"https://[a-zA-Z0-9.-]+", site):
        sys.exit("Укажи SITE_DOMAIN в .env")
    if not re.fullmatch(r"https://[a-zA-Z0-9.-]+", origin):
        sys.exit("Укажи R2_PUBLIC_URL в .env.r2")
    track = os.environ.get("TRACK")
    if track and not re.fullmatch(r"[a-zA-Z0-9_-]{1,90}", track):
        sys.exit("Недопустимый TRACK")
    songs = {s["id"]: s for s in json.loads((root / "songs.json").read_text())}
    if track and track not in songs:
        songs[track] = json.loads((root / "outbox" / track / "song.json").read_text())
    objects = None
    if not check:
        if not re.fullmatch(r"[a-f0-9]{32}", account) or not bucket:
            sys.exit("Укажи R2_ACCOUNT_ID и R2_BUCKET в .env.r2")
        listing = s3("list-objects-v2", "--prefix", "videos/")
        objects = {(item["ETag"].strip('"'), item["Size"]): item["Key"]
                   for item in listing.get("Contents", []) if item["Key"].endswith(".mp4")}
    saved = json.loads(manifest.read_text()) if manifest.exists() else {}
    missing = []
    for name in [track] if track else songs:
        video = videos / (name + ".mp4")
        if not video.is_file() or songs[name]["id"] != name or not trimmed(songs[name], probe(video)):
            sys.exit(f"{name}: сначала подготовь нормализованный MP4")
        url = publish(video, objects)
        if not url:
            missing.append(name)
            continue
        preview = videos / "previews" / video.name
        sample = publish(preview, objects) if preview.is_file() else None
        saved[name] = {"video": url, "preview": sample}
        print(f"{name}: MP4 проверен" + (", превью проверено" if sample else ", превью с VPS"), flush=True)
    if saved:
        with NamedTemporaryFile("w", dir=videos, delete=False) as tmp:
            json.dump(saved, tmp, indent=2)
        os.replace(tmp.name, manifest)
    if missing:
        sys.exit("Нет на R2: " + ", ".join(missing))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"Синхронизация R2 прервана: {error}")
