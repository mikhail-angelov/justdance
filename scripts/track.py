# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = ["mediapipe==0.10.21"]
# ///
"""Prepare a poster and time-aligned poses in 640x360 video coordinates."""
import json
from pathlib import Path
import subprocess
import sys

import mediapipe as mp
from mediapipe.tasks.python import BaseOptions, vision
import numpy as np
from video import probe, trimmed, videos, youtube_id

assets = Path(__file__).resolve().parents[1] / "public"
downloads = Path.home() / "Downloads"
root = assets.parent
ffmpeg = ["ffmpeg", "-y", "-v", "error", "-threads", "2"]


def fit(width, height):
    # Keep body proportions when a source is 4:3 (e.g. Jerk It Out).
    return (f"scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,"
            f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1")


def process(song, source, output=None, cover=None):
    song["youtube"] = youtube_id(source, song.get("youtube", ""))
    name = song["id"]
    start, duration, count = song["start"], song["duration"], song["coaches"]
    if trimmed(song, probe(source)):
        start = 0
    target = output or videos.parent / "track-assets"
    target.mkdir(parents=True, exist_ok=True)
    poster = ["-i", str(cover)] if cover else ["-ss", str(start+song["poster"]), "-i", str(source)]
    subprocess.run(ffmpeg + poster + ["-frames:v", "1", "-vf", fit(800,450), "-q:v", "2",
                   str(target / ("cover.jpg" if output else f"{name}.jpg"))], check=True)

    fps = 12
    # Keep background dancers out of the solo coach's detection area.
    width = {"cheap-thrills": 416, "dark-horse": 224}.get(name, 640)
    height = 360
    options = vision.PoseLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=str(assets / "pose.task")),
        running_mode=vision.RunningMode.VIDEO, num_poses=count,
        min_pose_detection_confidence=0.35,
        min_pose_presence_confidence=0.4,
    )
    indices = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]
    def joints(pose, left, top, w, h):
        return [[round(pose[i].x*w)+left, round(pose[i].y*h)+top,
                 round(pose[i].visibility, 2)] for i in indices]


    def frames_from_video():
        command = ffmpeg + ["-ss", str(start), "-i", str(source), "-t", str(duration), "-vf", f"fps={fps},{fit(640,360)},crop={width}:{height}",
                            "-pix_fmt", "rgb24", "-f", "rawvideo", "-"]
        with subprocess.Popen(command, stdout=subprocess.PIPE) as video:
            while data := video.stdout.read(width * height * 3):
                yield np.frombuffer(data, np.uint8).reshape(height, width, 3)
            if video.wait():
                raise RuntimeError("Video decoding failed")


    def detect():
        bodies = []
        with vision.PoseLandmarker.create_from_options(options) as model:
            for i, pixels in enumerate(frames_from_video()):
                frame = mp.Image(image_format=mp.ImageFormat.SRGB, data=pixels)
                poses = model.detect_for_video(frame, round(i * 1000 / fps)).pose_landmarks
                bodies.append([joints(p, (640-width)//2, 0, width, height) for p in poses])
        return bodies


    # The trio mostly dances in three lanes. Look again in a tight crop when the
    # full-frame detector misses someone or connects joints from different people.
    def refine_trio(bodies):
        options.running_mode = vision.RunningMode.IMAGE
        options.num_poses = 1
        options.min_pose_detection_confidence = 0.22

        def valid(p):
            shoulder_y = (p[0][1] + p[1][1]) / 2
            hip_y = (p[6][1] + p[7][1]) / 2
            return (shoulder_y < 255 and hip_y - shoulder_y > 15 and
                    abs(p[0][0] - p[1][0]) < 70 and abs(p[6][0] - p[7][0]) < 62 and
                    all(abs(p[a][0] - p[b][0]) < 88 for a, b in [(0,2),(1,3),(2,4),(3,5),(0,6),(1,7)]))

        def center(p):
            return (p[6][0] + p[7][0]) / 2

        with vision.PoseLandmarker.create_from_options(options) as model:
            for pixels, people in zip(frames_from_video(), bodies):
                found = []
                for p in people:
                    if valid(p) and all(abs(center(q)-center(p)) > 40 for q in found):
                        found.append(p)
                for x in (320, 205, 435):
                    if len(found) == 3 or any(abs(center(p)-x) < 60 for p in found):
                        continue
                    crop = pixels[55:345, x-87:x+87].copy()
                    # The central coach has bright white limbs on a black stage.
                    for pixels_in_lane in (crop, 255 - crop):
                        frame = mp.Image(image_format=mp.ImageFormat.SRGB, data=pixels_in_lane)
                        poses = model.detect(frame).pose_landmarks
                        if not poses:
                            continue
                        p = joints(poses[0], x-87, 55, 174, 290)
                        if valid(p) and abs(center(p)-x) < 70 and all(abs(center(q)-center(p)) > 42 for q in found):
                            found.append(p)
                            break
                people[:] = found


    bodies = detect()
    if name == "where-have-you-been":
        refine_trio(bodies)
    frames = [poses[0] if poses else None for poses in bodies]
    coverage = 1 - frames.count(None) / len(frames)
    print(f"{name}: {len(frames)} frames, {coverage:.1%} with a pose")
    track = dict(fps=fps, frames=frames)
    if count > 1:
        track["extras"] = [poses[1:] for poses in bodies]
    path = target / ("track.json" if output else f"{name}.json")
    path.write_text(json.dumps(track, separators=(",", ":")))
    if not output:
        return
    if coverage < .1:
        raise ValueError("Too few poses detected to publish")
    script = """import {difficulty} from './src/client/difficulty.ts'
    import fs from 'node:fs'
    console.log(difficulty(JSON.parse(fs.readFileSync(process.argv[1]))))"""
    song["level"] = int(subprocess.check_output(["node", "--input-type=module", "-e", script, str(path)], cwd=root))
    (target / "song.json").write_text(json.dumps(song, ensure_ascii=False))
    package = target.parent / f"{name}.move.json"
    package.write_text(json.dumps(dict(song=song,track=track),ensure_ascii=False,separators=(",",":")))
    print(f"Готово: {package}")


if __name__ == "__main__":
    name = sys.argv[1]
    song = next(s for s in json.loads((root / "songs.json").read_text()) if s["id"] == name)
    folder = downloads if name == "cheap-thrills" else downloads / "yt"
    source = Path(sys.argv[2]) if len(sys.argv) > 2 else videos / f"{name}.mp4"
    if len(sys.argv) == 2 and not source.is_file():
        source = max(folder.glob(f'*{song["youtube"]}*.mp4'), key=lambda p: p.stat().st_size)
    if not trimmed(song, probe(source)) and (youtube_id(source) or source.stem) != song["youtube"]:
        raise ValueError(f'Check the YouTube ID in {source.name}')
    process(song,source)
