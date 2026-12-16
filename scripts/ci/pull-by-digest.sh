#!/usr/bin/env bash
# Шаг 217.5 (решение владельца 2026-12-17): образ по digest для шага CI — сначала mirror.gcr.io (с повторами: у зеркала минутная квота,
# 2026-12-16 «Quota exceeded … per minute»), затем Docker Hub анонимно (логин раннера снят шагом задания). Digest один — содержимое одно.
# Печатает ссылку, которая скачалась: docker run берёт её.
#   img="$(scripts/ci/pull-by-digest.sh clickhouse/clickhouse-server:26.8.67.13@sha256:…)" && docker run … "$img"
set -uo pipefail
ref="${1:?образ по digest: имя:тег@sha256:…}"
case "${ref}" in *:*@sha256:*) ;; *) echo "только ссылка с тегом и digest: ${ref}" >&2; exit 2 ;; esac
case "${ref}" in mirror.gcr.io/*) echo "ссылка — имя Docker Hub, зеркало подставляется здесь: ${ref}" >&2; exit 2 ;; esac
repo="${ref%%:*}"
[[ "${repo}" == */* ]] || repo="library/${repo}"
mirror="mirror.gcr.io/${repo}:${ref#*:}"
err="$(mktemp)"
for delay in 0 20 40; do
  sleep "${delay}"
  if docker pull -q "${mirror}" > /dev/null 2> "${err}"; then echo "${mirror}"; exit 0; fi
  echo "mirror.gcr.io: $(head -c 300 "${err}")" >&2
done
for delay in 0 20; do
  sleep "${delay}"
  if docker pull -q "${ref}" > /dev/null 2> "${err}"; then echo "${ref}"; exit 0; fi
  echo "Docker Hub: $(head -c 300 "${err}")" >&2
done
echo "образ ${ref} не скачался ни с зеркала, ни с Docker Hub" >&2
exit 1
