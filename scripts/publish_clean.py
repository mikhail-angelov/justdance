"""Publish reviewed renders, retaining prior immutable R2 URLs for rollback."""
import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import time
from urllib.request import urlopen

from r2 import manifest, site, checksum
from video import root

work = root / 'local/batch'
staged = work / 'videos'
host = os.environ['SSH_TARGET']


def remote():
    raw = subprocess.check_output(['ssh', host, 'cat /opts/justdance/videos/r2.json'])
    return json.loads(raw)


def publish(name):
    if not re.fullmatch(r'[a-z0-9-]+', name):
        sys.exit('Недопустимый ID')
    file = staged / (name + '.mp4')
    preview = staged / 'previews' / file.name
    if not file.is_file():
        sys.exit(f'{name}: нет обработанного ролика')
    saved = remote()
    if saved != json.loads(manifest.read_text()):
        sys.exit('Список R2 на VPS отличается от локального')
    backup = work / 'sources.json'
    if saved.get(name) != json.loads(backup.read_text()).get(name):
        sys.exit(f'{name}: источник в каталоге изменился после обработки')
    staging = staged / 'r2.json'
    shutil.copyfile(manifest, staging)
    env = dict(os.environ, TRACK=name, MOVE_DATA=str(work))

    def run(*cmd):
        subprocess.run(cmd, check=True, env=env, cwd=root)

    run('python3', 'scripts/previews.py')
    run('python3', 'scripts/r2.py')
    entry = json.loads(staging.read_text())[name]
    if remote() != saved:
        sys.exit('Список R2 изменился во время загрузки')
    run('bash', 'scripts/deploy.sh', 'video')
    result = subprocess.check_output(['ssh', host,
        f'cd /opts/justdance/videos && md5sum {file.name} previews/{file.name}'], text=True)
    if [line.split()[0] for line in result.splitlines()] != [checksum(file), checksum(preview)]:
        sys.exit(f'{name}: контрольные суммы на VPS не совпали')
    run('bash', 'scripts/deploy.sh', 'r2')
    if remote() != json.loads(staging.read_text()):
        sys.exit('Список R2 на VPS не совпал с опубликованным')
    manifest.with_suffix('.tmp').write_bytes(staging.read_bytes())
    os.replace(manifest.with_suffix('.tmp'), manifest)
    # The catalog has a ten-second in-process cache.
    for delay in (0, 12):
        time.sleep(delay)
        with urlopen(site+'/api/catalog', timeout=20) as response:
            rows = json.load(response)['songs']
        song = next(s for s in rows if s['id'] == name)
        if song.get('r2') == entry:
            break
    else:
        sys.exit(f'{name}: каталог не вернул новую версию')
    (manifest.parent / 'previews').mkdir(exist_ok=True)
    shutil.copyfile(preview, manifest.parent / 'previews' / file.name)
    file.unlink()
    preview.unlink()
    print(f'{name}: опубликован и проверен', flush=True)


if __name__ == '__main__':
    tracks = sys.argv[1:] or os.getenv('TRACK', '').split()
    if not tracks:
        sys.exit('Укажите ID проверенных треков')
    lock = (work / 'publish.lock').open('w')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    for track in tracks:
        publish(track)
