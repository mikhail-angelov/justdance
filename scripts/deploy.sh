#!/usr/bin/env bash
set -euo pipefail
host=${SSH_TARGET:?Set SSH_TARGET to user@host}
[[ $host != -* && "$host" =~ ^[a-zA-Z0-9_@.-]+$ ]] || exit 2
remote_dir=/opts/justdance
if [[ $1 == install || $1 == deploy ]]; then
  image=$(bash scripts/e2e.sh)
  [[ $image =~ ^ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$ ]] || exit 1
  # Only the Compose file travels to the VPS. Keep its tested image across restarts.
  sed "s|^    image: .*|    image: $image|" docker-compose.yml |
    ssh "$host" "set -eu; cd $remote_dir; image=$image; action=$1;" '
      test -s .env || { echo "Missing server .env" >&2; exit 1; }
      grep -Eq "^ADMIN_PASSWORD=.{16,}$" .env || { echo "Check ADMIN_PASSWORD in server .env" >&2; exit 1; }
      docker network inspect proxy-net >/dev/null
      candidate=$(mktemp ./compose.XXXXXXXX)
      trap "rm -f $candidate" EXIT
      cat > "$candidate"
      test "$(docker compose -f "$candidate" config --images app)" = "$image"
      mkdir -p videos
      mv "$candidate" docker-compose.yml
      if test "$action" = deploy; then
        docker compose -f docker-compose.yml up -d --no-build --remove-orphans --wait
      fi
    '
elif [[ $1 == r2 ]]; then
  manifest="${MOVE_DATA:-$HOME/.local/share/move-party}/videos/r2.json"
  test -s "$manifest" || { echo "Run make upload-r2 or make check-r2 first"; exit 1; }
  rsync -pt --checksum --chmod=ugo=r,u+w --itemize-changes "$manifest" "$host:$remote_dir/videos/r2.json"
elif [[ $1 == previews ]]; then
  dir="${MOVE_DATA:-$HOME/.local/share/move-party}/videos"
  if [[ -n ${TRACK:-} ]]; then
    [[ ${TRACK:-} =~ ^[a-zA-Z0-9_-]{1,90}$ ]] || { echo 'Set TRACK to a prepared id'; exit 2; }
    files=("$dir/$TRACK.mp4")
  else
    files=("$dir"/*.mp4)
  fi
  previews=()
  for file in "${files[@]}"; do
    test -s "$file" || { echo "Missing $file. Run make prepare-video first."; exit 1; }
    previews+=("$dir/previews/${file##*/}")
  done
  python3 scripts/previews.py
  ssh "$host" "mkdir -p $remote_dir/videos/previews"
  rsync -pt --chmod=ugo=r,u+w --itemize-changes "${previews[@]}" "$host:$remote_dir/videos/previews/"
elif [[ $1 == track ]]; then
  [[ ${TRACK:-} =~ ^[a-zA-Z0-9_-]{1,90}$ ]] || { echo 'Set TRACK to a prepared id'; exit 2; }
  cd "outbox/$TRACK"
  for f in track.json cover.jpg song.json; do test -s "$f"; done
  COPYFILE_DISABLE=1 tar -cf - song.json cover.jpg track.json |
    ssh "$host" "cd $remote_dir && docker compose -f docker-compose.yml exec -T app sh -ec '
      cd /data/library
      temp=\$(mktemp -d .upload.XXXXXX)
      tar -xf - -C \"\$temp\"
      if [ -d $TRACK ]; then mv -- $TRACK \"\$temp.previous\"; fi
      mv -- \"\$temp\" $TRACK
    '"
else
  exit 2
fi
