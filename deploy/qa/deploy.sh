#!/usr/bin/env bash
# Шаг 121 (QA-A): выкладка одной командой — код нужной версии, зависимости и сборка интерфейса, версия сборки, база заново (миграции новой
# версии, демо заново), процессы, проверка. База QA пересоздаётся при каждой выкладке: миграции применяются к чистой базе так же, как в CI,
# и демо всегда свежее (~3 минуты). Сброс отказывает базе без стража P0-09 (scripts/qa-reset.sh).
#   deploy/qa/deploy.sh [<git-ref>] [--first-time]
# <git-ref> — тег или коммит (qa-YYYYMMDD.N на зелёном SHA); без него — текущая рабочая копия. --first-time — первая выкладка: базы ещё нет.
set -euo pipefail
cd "$(dirname "$0")/../.."
REF=""
FIRST=()
for a in "$@"; do
  case "$a" in --first-time) FIRST=(--first-time) ;; -*) echo "неизвестный ключ: $a" >&2; exit 2 ;; *) REF="$a" ;; esac
done
if [ -n "${REF}" ]; then
  if [ -z "${REPRACER_DEPLOY_REEXEC:-}" ]; then
    [ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "в рабочей копии правки — переключать версию нельзя" >&2; exit 1; }
    git fetch --quiet --tags origin
    git checkout --quiet --detach "${REF}"
    # Шаг 217.6 (решение владельца 2026-12-17): дальше выкладку ведёт deploy.sh ВЫКЛАДЫВАЕМОЙ версии. Запущенный скрипт — прежней версии, а
    # файлы на диске уже новые: 2026-12-17 прежний deploy.sh искал образ Node в новом compose.yaml по своему правилу, взял образ PostgreSQL и
    # упал на `npm ci`. Перезапуск — один раз: переменная называет версию, на которую переключились, и второй раз скрипт себя не запускает
    exec env REPRACER_DEPLOY_REEXEC="$(git rev-parse HEAD)" deploy/qa/deploy.sh "$@"
  fi
  [ "$(git rev-parse HEAD)" = "${REPRACER_DEPLOY_REEXEC}" ] && [ "$(git rev-parse --verify "${REF}^{commit}")" = "${REPRACER_DEPLOY_REEXEC}" ] \
    || { echo "выкладка перезапущена для ${REPRACER_DEPLOY_REEXEC}, а запрошена ${REF}, рабочая копия — на $(git rev-parse HEAD): остановлено" >&2; exit 1; }
fi
sha="$(git rev-parse HEAD)"
# Правки в рабочей копии — версия так и называется: подвал и /healthz не выдают её за чистую
[ -z "$(git status --porcelain --untracked-files=no)" ] || sha="${sha}-dirty"
# Зависимости и сборка — официальным образом Node из строки FROM рабочего образа (шаг 217.3: в рабочем образе npm нет); на хосте Node не нужен
NODE_IMAGE="$(awk '/^FROM /{print $2; exit}' deploy/runtime/Dockerfile)"
[ -n "${NODE_IMAGE}" ] || { echo "в deploy/runtime/Dockerfile нет строки FROM" >&2; exit 1; }
echo "== зависимости и сборка интерфейса (${sha})"
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm -v "${PWD}":/app -w /app "${NODE_IMAGE}" \
  sh -c 'npm ci --no-audit --no-fund && node scripts/browser-imports.mjs && npm run build -w @repracer/console'
printf 'REPRACER_BUILD_SHA=%s\nREPRACER_BUILD_AT=%s\n' "${sha}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > deploy/qa/build.env
# Шаг 217.3: рабочий образ процессов (официальный Node без npm) собирается заново на каждой выкладке — иначе compose взял бы прежний
echo "== рабочий образ Node без npm (deploy/runtime/Dockerfile)"
deploy/qa/compose.sh build
deploy/qa/reset.sh ${FIRST[@]+"${FIRST[@]}"}
deploy/qa/smoke.sh
