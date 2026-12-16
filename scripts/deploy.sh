#!/usr/bin/env bash
set -euo pipefail
host=${SSH_TARGET:?Set SSH_TARGET to user@host}
[[ $host != -* && "$host" =~ ^[a-zA-Z0-9_@.-]+$ ]] || exit 2
remote_dir=/opts/justdance
if [[ $1 == install ]]; then
  env -u ADMIN_PASSWORD node --env-file=.env -e 'if ((process.env.ADMIN_PASSWORD || "").length < 16) {
    console.error("Set ADMIN_PASSWORD in .env (at least 16 characters)")
    process.exit(1)
  }'
  chmod 600 .env
  ssh "$host" "docker compose version && docker network inspect proxy-net >/dev/null && mkdir -p $remote_dir/videos"
  rsync -pt --checksum docker-compose.yml .env "$host:$remote_dir/"
  ssh "$host" "cd $remote_dir && docker compose config --quiet"
elif [[ $1 == deploy ]]; then
  ssh "$host" "cd $remote_dir && docker compose -f docker-compose.yml up -d --no-build --remove-orphans --wait"
elif [[ $1 == r2 ]]; then
  manifest="${MOVE_DATA:-$HOME/.local/share/move-party}/videos/r2.json"
  test -s "$manifest" || { echo "Run make upload-r2 or make check-r2 first"; exit 1; }
  rsync -pt --checksum --chmod=ugo=r,u+w --itemize-changes "$manifest" "$host:$remote_dir/videos/r2.json"
elif [[ $1 == video || $1 == videos || $1 == previews ]]; then
  dir="${MOVE_DATA:-$HOME/.local/share/move-party}/videos"
  if [[ $1 == video ]]; then
    [[ ${TRACK:-} =~ ^[a-zA-Z0-9_-]{1,90}$ ]] || { echo 'Set TRACK to a prepared id'; exit 2; }
    files=("$dir/$TRACK.mp4")
  else
    unset TRACK
    files=("$dir"/*.mp4)
  fi
  previews=()
  for file in "${files[@]}"; do
    test -s "$file" || { echo "Missing $file. Run make prepare-video first."; exit 1; }
    previews+=("$dir/previews/${file##*/}")
  done
  python3 scripts/previews.py
  ssh "$host" "mkdir -p $remote_dir/videos/previews"
  if [[ $1 != previews ]]; then
    rsync -Lpt --chmod=ugo=r,u+w --itemize-changes "${files[@]}" "$host:$remote_dir/videos/"
  fi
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
