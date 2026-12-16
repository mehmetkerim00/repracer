#!/usr/bin/env bash
# Шаг 217.3 (решение владельца 2026-12-17): процессы пилота работают от uid 1000 — образ deploy/runtime (USER node) и `user: "1000:1000"`
# в compose, — а файлы секретов — 600 (deploy/pilot/push-secrets.sh, владелец — пользователь выкладки). Файл другого владельца процесс не
# прочтёт и упадёт при старте. Проверка — до сборки и подъёма: отказ с именем файла (README, «Отличия пилота»: uid пользователя deploy — 1000).
#   deploy/pilot/secrets-owner.sh <каталог секретов>
set -euo pipefail
dir="${1:?каталог секретов}"
uid="${REPRACER_PROCESS_UID:-1000}"
if [ ! -d "${dir}" ] || [ ! -r "${dir}" ] || [ ! -x "${dir}" ]; then
  echo "SECRETS RED: каталог секретов ${dir} не читается пользователем выкладки (uid $(id -u))" >&2
  exit 1
fi
stranger="$(find "${dir}" ! -uid "${uid}" -print -quit)"
if [ -n "${stranger}" ]; then
  owner="$(stat -c %u "${stranger}" 2> /dev/null || stat -f %u "${stranger}")"
  echo "SECRETS RED: ${stranger} принадлежит uid ${owner}, а процессы работают от uid ${uid} — файл секрета 600 им не прочесть" >&2
  exit 1
fi
echo "SECRETS OK: каталог секретов и все его файлы — uid ${uid}, процессы прочтут свои секреты"
