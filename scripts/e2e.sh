#!/usr/bin/env bash
set -euo pipefail

if [[ -z ${DOCKER_CONTEXT:-} && -z ${DOCKER_HOST:-} && ! -S /var/run/docker.sock && -S $HOME/.colima/default/docker.sock ]]; then
  export DOCKER_CONTEXT=colima
fi
endpoint=${DOCKER_HOST:-}
if [[ -n ${DOCKER_CONTEXT:-} || -z $endpoint ]]; then
  endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
fi
[[ $endpoint == unix://* ]] || { echo 'Для E2E нужен локальный Docker' >&2; exit 1; }

# Only the tested digest goes to stdout. The deploy command consumes it directly.
repo=${APP_IMAGE%:latest}
[[ $repo =~ ^ghcr\.io/[a-z0-9._/-]+$ ]] || { echo 'Set APP_IMAGE=ghcr.io/owner/repository:latest in .env' >&2; exit 1; }
pull=$(docker pull --platform linux/amd64 "$repo:latest")
echo "$pull" >&2
digest=$(awk '/^Digest: / {print $2}' <<< "$pull")
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || { echo 'Не удалось определить digest latest' >&2; exit 1; }
image="$repo@$digest"
docker image inspect --format 'MOVE! latest · {{index .Config.Labels "org.opencontainers.image.revision"}}' "$image" >&2
DOCKER_DEFAULT_PLATFORM=linux/amd64 node scripts/e2e.mjs "$image" >&2
echo "$image"
