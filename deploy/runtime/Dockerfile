# Шаг 217.3 (решение владельца 2026-12-17): рабочий образ процессов — официальный образ Node без менеджеров пакетов.
# Процессы запускаются командой `node` на исходниках репозитория (только чтение); npm нужен лишь на шаге сборки (`npm ci` и интерфейс),
# а он идёт тем же официальным образом в разовом контейнере (deploy/pilot/deploy.sh, deploy/qa/deploy.sh — образ берут из строки FROM
# этого файла). В рабочих контейнерах npm, npx, corepack и yarn нет — находки Trivy в npm образа Node (в том числе CRITICAL cross-spawn)
# рабочих образов не касаются. Версия и digest — те же, что у всех ссылок на образ Node (scripts/test/pinned-images.test.ts); что
# удалено — правило «step 217.3» там же и проверка собранного образа в задании «images (trivy)» (.github/workflows/security.yml).
FROM node:22.24.0-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-v* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && for tool in npm npx corepack yarn yarnpkg; do if command -v "$tool"; then echo "$tool остался в рабочем образе" >&2; exit 1; fi; done \
 && node --version
# Не root: пользователь `node` образа (uid 1000) — тот же, что у `user: "1000:1000"` всех рабочих сервисов (Trivy DS-0002)
USER node
