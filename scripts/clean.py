# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["opencv-python-headless", "numpy", "onnxruntime"]
# ///
"""Render cleaned catalog videos into local/batch, retaining exact audio and timing."""
import argparse
import fcntl
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from fractions import Fraction

import cv2 as cv
import numpy as np

from hud import LAYOUTS, load_model, layout, dancers, restore, protect, composite
from r2 import checksum
from video import videos, root

work = root / 'local/batch'
output = work / 'videos'


def probe(file):
    return json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', '-show_entries',
        'stream=codec_name,width,height,avg_frame_rate,nb_frames,duration,pix_fmt:format_tags=comment',
        '-of', 'json', file]))


def verify(source, dest):
    before, after = probe(source), probe(dest)
    for streams in (before['streams'], after['streams']):
        video, audio = streams
        if video['codec_name'] != 'h264' or audio['codec_name'] != 'aac':
            raise ValueError('Ожидался H.264 + AAC')
    for key in ('width', 'height', 'avg_frame_rate', 'nb_frames', 'duration'):
        if before['streams'][0][key] != after['streams'][0][key]:
            raise ValueError(f'Изменился {key}')
    if before['format'] != after['format']:
        raise ValueError('Изменилась метка MOVE')
    def audio_hash(file):
        return subprocess.check_output(['ffmpeg', '-v', 'error', '-xerror', '-i', file,
                                        '-map', '0:a', '-c', 'copy', '-f', 'hash', '-'])
    if audio_hash(source) != audio_hash(dest):
        raise ValueError('Звук изменился')


def render(source, dest, name, net):
    info = probe(source)['streams'][0]
    width, height = info['width'], info['height']
    frames = int(info['nb_frames'])
    if Fraction(info['avg_frame_rate']) != 30 or info['pix_fmt'] != 'yuv420p':
        raise ValueError('Нужен нормализованный исходник 30 fps, yuv420p')
    cap = cv.VideoCapture(str(source))
    # A subscription popup and a player-selection screen obscure the opening.
    # Hold the first clear pose, without shifting any later frame or the audio.
    first = {'pchelovod': 60, 'con-calma': 110, 'utrennyaya-zaryadka': 60}.get(name, 0)
    if first:
        cap.set(cv.CAP_PROP_POS_FRAMES, first)
        ok, opening = cap.read()
        if not ok:
            raise ValueError(f'{name}: не удалось прочитать начало танца')
    encoder = (['-c:v', 'h264_videotoolbox', '-b:v', '3600k'] if sys.platform == 'darwin'
               else ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17'])
    cmd = ['ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-y', '-f', 'rawvideo', '-pix_fmt',
           'bgr24', '-s', f'{width}x{height}', '-r', '30', '-i', '-', '-i', str(source),
           '-map', '0:v', '-map', '1:a', '-map_metadata', '1', '-vf', 'scale=out_color_matrix=bt709,format=yuv420p',
           '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
           *encoder, '-c:a', 'copy', '-movflags', '+faststart', str(dest)]
    zones = layout(name)
    review = []
    samples = set(np.linspace(45, frames-45, 12, dtype=int))
    previous = np.zeros_like(zones)
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as ff:
        # Cover the full motion between detections without letting a missed
        # detection erase a limb for a single frame.
        for start in range(0, frames, 5):
            batch = []
            for _ in range(min(5, frames-start)):
                if start + len(batch) <= first and first:
                    batch.append(opening)
                    continue
                ok, frame = cap.read()
                if not ok:
                    raise ValueError(f'Ошибка декодирования на кадре {start}')
                batch.append(frame)
            current = dancers(net, batch[len(batch)//2])
            if name in ('7-rings', 'utrennyaya-zaryadka', 'lyubimka', 'kill-this-love',
                        'temperature', 'tainted-love', 'con-calma', 'taki-taki'):
                # Use a second view of the right-hand dancers when figures overlap.
                right = dancers(net, batch[len(batch)//2][:, width//2:])
                current[:, 153:] = np.maximum(current[:, 153:], cv.resize(right, (153, 172)))
            guard = protect(name, np.maximum(current, previous))
            previous = current
            for j, frame in enumerate(batch):
                small = cv.resize(frame, (306, 172))
                active = zones
                if name in ('hot-n-cold', 'pump-it') and start < 145:
                    active = zones.copy()
                    active[109:140, 38:188] = 1
                if name == 'good-feeling':
                    # The yellow gloves can extend outside the model mask.
                    b, g, r = cv.split(small[:70, 108:210])
                    gloves = cv.dilate(((r > 165) & (g > 122) & (b < 100)).astype('f'), np.ones((11, 11), 'uint8'))
                    guard[:70, 108:210] = np.maximum(guard[:70, 108:210], gloves)
                if name in ('lyubimka', 'utrennyaya-zaryadka', 'temperature', 'kill-this-love'):
                    guard = guard.copy()
                    legs = small[114:155, 165:]
                    b, g, r = cv.split(legs)
                    colour = ((g > 122) & (r < 122)) | ((r > 165) & (g < 95))
                    if name == 'kill-this-love':
                        # The dancers wear navy boots, the pictograms are bright.
                        colour = (r < 97) & (g < 85) & (b < 123)
                        if start < 200:
                            active = zones.copy()
                            active[:24, :74] = 1
                    keep = cv.morphologyEx(colour.astype('uint8'), cv.MORPH_OPEN, np.ones((5, 5), 'uint8'))
                    keep = cv.dilate(keep, np.ones((3, 3), 'uint8'))
                    if name in ('temperature', 'kill-this-love'):
                        if name == 'temperature':
                            # Retain broad saturated trousers and boots, rejecting
                            # the narrow outlines of the incoming pictograms.
                            vivid = ((r > 164) & (g < 134)) | ((r > 182) & (g > 122) & (b < 119))
                            vivid |= (g > 129) & (r < 94) & (b < 201)
                            fabric = cv.morphologyEx(vivid.astype('uint8'), cv.MORPH_OPEN,
                                                     np.ones((5, 5), 'uint8'))
                            # Fill the gap from calf to ankle in overexposed flashes.
                            # Only extend below a detected leg, never a free-floating cue.
                            calf = guard[115:127, 165:].mean(axis=0, keepdims=True)
                            reach = cv.dilate(calf, np.ones((1, 13), 'uint8'))
                            feet = cv.dilate(fabric, np.ones((9, 7), 'uint8'))[13:]
                            # Keep a bright calf during flashes, but never let
                            # the white outlines of cues expand the ankle mask.
                            bright = cv.blur((legs[:12, :, 1] > 170).astype('f'), (14, 11))
                            light = cv.erode(bright, np.ones((5, 5), 'uint8')).mean(axis=0)
                            confidence = np.maximum(feet, (light > .7).astype('f'))
                            guard[127:155, 165:] = confidence * np.clip(1.7*reach, 0, 1)
                        else:
                            guard[127:155, 165:] = keep[13:]
                        guard[149:, :133] = 0
                    else:
                        guard[114:155, 165:] = np.maximum(guard[114:155, 165:], keep)
                if name == 'tainted-love':
                    # The HUD starts immediately below the dancers' knees.
                    guard = guard.copy()
                    guard[122:142, 165:] *= np.linspace(1, 0, 20, dtype='f')[:, None]
                    guard[142:, 165:] = 0
                fill, a = restore(small, active, guard)
                if name == 'what-is-love':
                    # The HUD covers the seats in this close-up. Continue the
                    # jackets down from the last clear rows rather than from
                    # the dark car interior at the sides.
                    strip = cv.blur(small[111:129], (17, 7))
                    fill[62:] = cv.resize(strip[::-1], (153, 24))
                    fade = np.linspace(0, 1, 23, dtype='f')[:, None]
                    a[118:141] = fade
                    a[141:] = 1
                cleaned = composite(frame, fill, a)
                if first and start + j < first:
                    cleaned = cv.convertScaleAbs(cleaned, alpha=.25+.75*(start+j)/first)
                ff.stdin.write(cleaned.data)
                if start+j in samples:
                    review.append(cv.resize(cleaned, (306, 172)))
        ff.stdin.close()
        if ff.wait():
            raise RuntimeError(f'ffmpeg: {ff.returncode}')
    cap.release()
    sheet = np.vstack([np.hstack(review[j:j+4]) for j in range(0, 12, 4)])
    cv.imwrite(str(work / (name + '.jpg')), sheet)


def process(name, url, net):
    target = output / (name + '.mp4')
    if target.exists():
        print(f'{name}: уже обработан')
        return
    size, digest = url.split('?v=')[1].split('-')
    source = work / 'input.mp4'
    temp = work / 'render.mp4'
    if shutil.disk_usage(work).free < int(size) + 600_000_000:
        raise OSError('Недостаточно места для следующего ролика')
    print(f'{name}: загрузка', flush=True)
    if not source.exists() or checksum(source) != digest:
        subprocess.run(['curl', '-fsSL', '--retry', '3', '--max-time', '300', url, '-o', source], check=True)
    if source.stat().st_size != int(size) or checksum(source) != digest:
        raise ValueError(f'{name}: размер или хеш исходника не совпал с R2')
    print(f'{name}: обработка', flush=True)
    render(source, temp, name, net)
    verify(source, temp)
    os.replace(temp, target)
    source.unlink()
    print(f'{name}: проверен ({target.stat().st_size/1e6:.1f} МБ)', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('tracks', nargs='*')
    parser.add_argument('--input', type=Path)
    parser.add_argument('--hud', nargs='+')
    args = parser.parse_args()
    cv.setNumThreads(1)
    if args.input or args.hud:
        if not args.input or not args.hud or len(args.tracks) != 1:
            parser.error('Для очистки при импорте нужны один трек, --input и --hud')
        name = args.tracks[0]
        zones = []
        for box in args.hud:
            x, y, right, bottom = map(int, box.split(','))
            if not (0 <= x < right <= 306 and 0 <= y < bottom <= 172):
                parser.error(f'Зона вне кадра: {box}')
            zones.append((x, y, right, bottom))
        LAYOUTS[name] = zones
        dest = args.input.with_suffix('.clean.mp4')
        render(args.input, dest, name, load_model())
        verify(args.input, dest)
        dest.replace(args.input)
        sys.exit(0)
    output.mkdir(parents=True, exist_ok=True)
    snapshot = work / 'sources.json'
    if not snapshot.exists():
        shutil.copyfile(videos / 'r2.json', snapshot)
    manifest = json.loads(snapshot.read_text())
    live = json.loads((videos / 'r2.json').read_text())
    pending = []
    for track in args.tracks or os.getenv('TRACK', '').split() or LAYOUTS:
        if track not in LAYOUTS:
            sys.exit(f'{track}: сначала укажите зоны интерфейса в hud.py')
        if live[track] != manifest[track]:
            print(f'{track}: версия в каталоге изменилась, пропускаю')
        else:
            pending.append(track)
    if pending:
        with (work / 'render.lock').open('w') as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                sys.exit('Другая обработка ещё использует временный файл')
            net = load_model()
            for track in pending:
                process(track, manifest[track]['video'], net)
