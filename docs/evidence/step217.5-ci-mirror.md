# Шаг 217.5: CI — без логина раннера в Docker Hub; образы по digest через mirror.gcr.io

Решение владельца 2026-12-17. С 2026-12-16 около 20:15 UTC CI стоял: каждое задание падало до первого теста — Docker Hub отвечал раннерам
GitHub `toomanyrequests: too many failed login attempts for username or IP address` (стопка 217.2–217.4 и caddy: `docker pull` образа сервиса
PostgreSQL, образа Node в смоуке развёртываний).

## Чей логин

Сообщение — не обычный лимит скачиваний. Наш CI в Docker Hub не логинится: в `.github/workflows` нет ни `docker login`, ни
`docker/login-action`, ни `credentials` у сервисов; секретов у репозитория — 0. Проба на раннере (временная ветка `probe/217.5-hub`,
одно задание, печатались только имена реестров, без значений):

| Путь | Итог |
|---|---|
| на раннере сохранён логин `https://index.docker.io/v1/` — учётная запись GitHub, не наша; скачивание с ним | отказ: «too many failed login attempts» |
| после `docker logout` — анонимно | скачивается |
| зеркало демона после перезапуска Docker | скачивается, но перезапуск снимает сервисные контейнеры задания |
| явная ссылка `mirror.gcr.io/…@sha256` | скачивается |

Первая редакция шага давала демону зеркало перечитыванием настройки (SIGHUP, без перезапуска): `docker info` зеркало показывал, а
скачивание всё равно шло на `registry-1.docker.io` — и с логином раннера отказывало (`unauthorized: incorrect username or password`).
Отменена.

## Что сделано

- **Сервисы и контейнеры заданий** (их скачивает раннер до первого шага, со своим логином): PostgreSQL в девяти заданиях `ci.yml` и образ
  Semgrep — `mirror.gcr.io/…` с тем же tag@digest; раннер сам повторяет скачивание.
- **`docker run` Redpanda и ClickHouse в шагах** — скриптом `scripts/ci/pull-by-digest.sh`: сначала зеркало с повторами (0, 20, 40 с), затем
  Docker Hub анонимно; скрипт печатает ссылку, которая скачалась. Причина: у зеркала минутная квота — вторая редакция шага взяла
  ClickHouse прямой ссылкой на зеркало и получила «Quota exceeded for quota metric 'Requests per project in the US multi-region' … per
  minute» (во время сбоя Docker Hub зеркалом пользуются все).
- **Задания, которые обращаются к Docker Hub шагами** (`full` — смоук развёртываний: `compose`, `build`; `clickhouse-compression`;
  `trivy-images`; еженедельный `image-rebuilds`): первым шагом `docker logout` и проверка, что логина Docker Hub больше нет. Дальше
  скачивание анонимное — каждая попытка входа с этим логином продлевала бы блокировку.
- **Файлы развёртываний не меняются**: серверы тянут те же образы с Docker Hub.

Подмена невозможна: ссылка через зеркало — по digest индекса образа, содержимое по адресу содержимого то же. Все шесть digest развёртываний
и Semgrep на зеркале есть (2026-12-17, `GET /v2/<образ>/manifests/<digest>` — 200).

## Правило

`scripts/test/pinned-images.test.ts` («step 217.5», [Р-146]):

- каждая ссылка на образ по digest в `.github/workflows` — `mirror.gcr.io/…` или аргумент `scripts/ci/pull-by-digest.sh`;
- у каждого задания, шаги которого обращаются к Docker Hub (`docker run|build|compose|pull|buildx imagetools`, смоук развёртываний,
  `trivy image`), шаг без логина раннера стоит раньше первого такого шага;
- тот же tag@digest, что в развёртываниях, — правило «step 217.2»: зеркало при сравнении не различается (`repoOf`); контроль — ссылка
  через зеркало с другим digest красная.

Красное сначала — на дереве до шага (`151b03ce`) 17 находок: 9 ссылок на PostgreSQL, 2 на ClickHouse, Redpanda, Semgrep — мимо зеркала;
задания `full`, `clickhouse-compression`, `trivy-images`, `image-rebuilds` — с логином раннера. Семь положительных контролей.

Миграций нет.
