#!/usr/bin/env bash
# Шаг 28, D: развёртывания поднимаются по-настоящему. Каждый из трёх процессов (планировщик, путь решения за брокером, приёмник
# уведомлений) стартует своим compose-файлом, читает секреты из файлов и обязан ответить 200 на /healthz. Не ответил — красная
# сборка и логи контейнера в журнале.
#
# Использование (CI): PG_HOST=host.docker.internal scripts/deploy-smoke.sh
# Данные синтетические: секреты создаются здесь же, во временном каталоге, и удаляются в конце.
set -euo pipefail
cd "$(dirname "$0")/.."

PG_HOST="${PG_HOST:-host.docker.internal}"
PG_PORT="${PG_PORT:-5432}"
DB="${DB:-repracer_eu}"
KAFKA="${KAFKA:-host.docker.internal:19092}"
CH_URL="${CH_URL:-http://host.docker.internal:18123}"
WAIT_SECONDS="${WAIT_SECONDS:-90}"

SECRETS="$(mktemp -d)"
# Шаг 217.3: файлы секретов принадлежат uid 1000 (ниже) — убирает их sudo
trap 'sudo rm -rf "$SECRETS" 2> /dev/null || rm -rf "$SECRETS"' EXIT
mkdir -p "$SECRETS/channels"
url() { printf 'postgres://%s@%s:%s/%s' "$1" "$PG_HOST" "$PG_PORT" "$DB" > "$SECRETS/$2"; }
url svc_scheduler scheduler_pg_url
url svc_app app_pg_url
url svc_stock stock_pg_url
url svc_exporter exporter_pg_url
url svc_dispatcher dispatcher_pg_url
url svc_relay relay_pg_url
url svc_inbound inbound_pg_url
# Шаг 37 [Р-159]: у консоли — по файлу на роль подключения (apps/console/server/config.ts, CONSOLE_ROLES)
for role in app admin authenticator onboarding provisioning dispatcher stock scheduler exporter fx_loader bulk_worker; do
  url "svc_${role}" "console_${role}_pg_url"
done
# Роль доставки алертов и ключ почты: их называет compose планировщика безусловно, и без файлов плоский профиль
# (без надстройки CI) не разбирается — находка 2 ревью шага 37
url svc_alert_delivery alert_delivery_pg_url
# Шаг 40 [Р-165]: роль панели оператора — свой файл, как у всех остальных
url svc_operator operator_pg_url
# Шаг 49 [Р-192]: приёмник eBay Account Deletion — своя роль, проверочный токен по правилам eBay (32–80 символов)
url svc_ebay_deletion ebay_deletion_pg_url
ebay_verification_token='syn_ci_verification-token_0123456789abcdef'
printf '%s' "$ebay_verification_token" > "$SECRETS/ebay_deletion_verification_token"
printf 'syn-ebay-client-secret-ci' > "$SECRETS/ebay_client_secret"
printf 'syn-mail-key' > "$SECRETS/mail_api_key"
# Адрес внешней отметки [Р-127]: синтетический, аккаунта сервиса у проекта нет (OQ-188). Нужен, чтобы РАЗБИРАЛАСЬ
# конфигурация плоского профиля; отметки при этом никто не шлёт — процессы CI поднимаются с выключателем
printf 'https://hc-ping.example.invalid/00000000-0000-4000-8000-000000000000' > "$SECRETS/heartbeat_url"
printf 'https://hc-ping.example.invalid/00000000-0000-4000-8000-000000000001' > "$SECRETS/console_heartbeat_url"
printf 'https://hc-ping.example.invalid/00000000-0000-4000-8000-000000000002' > "$SECRETS/worker_heartbeat_url"
printf 'https://hc-ping.example.invalid/00000000-0000-4000-8000-000000000003' > "$SECRETS/receiver_heartbeat_url"
printf 'https://hc-ping.example.invalid/00000000-0000-4000-8000-000000000004' > "$SECRETS/operator_heartbeat_url"
# Шаг 220: секреты монтируются пофайлово — файл, который называет развёртывание, должен существовать (иначе отказ подъёма)
printf 'https://hc-ping.example.invalid/00000000-0000-4000-8000-000000000005' > "$SECRETS/ebay_deletion_heartbeat_url"
printf 'https://hc-ping.example.invalid/00000000-0000-4000-8000-000000000006' > "$SECRETS/bulk_heartbeat_url"
# Шаг 38: ключ гостевого издателя — файлом, как в работе. Синтетический, создаётся здесь же и уходит вместе с каталогом
openssl ecparam -name prime256v1 -genkey -noout 2>/dev/null | openssl pkcs8 -topk8 -nocrypt -out "$SECRETS/console_guest_key" 2>/dev/null
printf 'ci-synthetic-ingest' > "$SECRETS/ch_ingest_password"
printf 'ci-synthetic-verifier' > "$SECRETS/ch_verifier_password"
# Очередь и ключи AWS — синтетические: живой очереди нет (OQ-167), проверяется старт процесса, а не работа с очередью
printf 'https://sqs.eu-west-1.amazonaws.com/000000000000/repracer-ci' > "$SECRETS/sqs_queue_url"
printf 'AKIASYNTHETIC0000001' > "$SECRETS/aws_access_key_id"
printf 'syn-aws-secret-access-key-0001' > "$SECRETS/aws_secret_access_key"
printf 'syn-aws-session-token-0001' > "$SECRETS/aws_session_token"
printf '{"clientKey":"syn-client","secretKey":"syn-secret"}' > "$SECRETS/channels/secret-ref_amazon-application"
# Конфигурации разбираются до поднятия контейнеров: так расхождение видно по имени переменной, а не по падению процесса в журнале
node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/deploy-config-check.mjs "$SECRETS"

# Шаг 217.3 (решение владельца 2026-12-17): секреты — как на сервере (deploy/pilot/push-secrets.sh): каталог 700, файлы 600, владелец —
# uid 1000, от которого работают контейнеры (образ deploy/runtime — USER node, compose — user 1000:1000). Раньше каталог открывался всем
# (chmod a+rX) — и CI не проверял главное: не-root процесс читает СВОИ файлы секретов, смонтированные по одному только на чтение.
# Пользователь раннера (uid 1001) их теперь не читает; всё, что нужно смоуку на хосте, взято до этой строки
sudo chown -R 1000:1000 "$SECRETS"
sudo find "$SECRETS" -type d -exec chmod 700 {} +
sudo find "$SECRETS" -type f -exec chmod 600 {} +

common_env=(
  "REPRACER_SECRETS_DIR=$SECRETS"
  "REPRACER_AMAZON_APPLICATION_CREDENTIALS_REF=secret-ref:amazon-application"
  "REPRACER_KAUFLAND_FALLBACK_EMAIL=ops@example.invalid"
)

# Отметка во внешнем сервисе выключена явно — в надстройках CI (OQ-188, OQ-198). Здесь её задавать бесполезно: в контейнер попадает
# только то, что названо в `environment` самого развёртывания, и первый прогон задачи D этим и упал (CI 35370892895)
declare -a stacks=(
  "scheduler|deploy/scheduler/compose.yaml|deploy/ci/scheduler.override.yaml|9464|REPRACER_CH_URL=$CH_URL REPRACER_CH_INGEST_USER=repracer_ci_ingest REPRACER_CH_VERIFIER_USER=repracer_ci_verifier"
  "worker|deploy/worker/compose.yaml|deploy/ci/worker.override.yaml|9465|REPRACER_KAFKA_BROKERS=$KAFKA"
  "receiver|deploy/notification-receiver/compose.yaml|deploy/ci/receiver.override.yaml|9466|REPRACER_AMAZON_REGION=EU REPRACER_AMAZON_APPLICATION_ID=amzn1.sellerapps.app.00000000-0000-0000-0000-000000000000"
)

started=()
failed=0
for stack in "${stacks[@]}"; do
  IFS='|' read -r name compose override port extra <<< "$stack"
  echo "== $name"
  # shellcheck disable=SC2086
  env "${common_env[@]}" $extra docker compose -f "$compose" -f "$override" up -d
  started+=("$name|$compose|$override|$extra")
  ok=0
  for _ in $(seq 1 "$WAIT_SECONDS"); do
    if curl -sf "http://127.0.0.1:$port/healthz" > /dev/null; then ok=1; break; fi
    sleep 1
  done
  if [ "$ok" = 1 ]; then
    echo "   $name: /healthz ответил 200"
    curl -s "http://127.0.0.1:$port/metrics" | head -5
  else
    echo "   $name: /healthz не ответил за ${WAIT_SECONDS} с"
    # shellcheck disable=SC2086
    env "${common_env[@]}" $extra docker compose -f "$compose" -f "$override" logs --tail 80
    failed=1
  fi
done

# --------------------------------------------------------------------------- Р-159: профиль production целиком
# Поднимается ВЕСЬ профиль (прокси + консоль), и прогон ходит по нему как браузер: через прокси, без заголовков, которых
# не послала бы страница. До шага 37 прокси отвечал 503 — консоли как процесса не было (OQ-221)
# Интерфейс собирается ДО подъёма: контейнер видит репозиторий только на чтение и собрать себя не может [Р-159]
if [ ! -f apps/console/dist/index.html ]; then
  echo "== сборка интерфейса (apps/console/dist)"
  npm run build -w apps/console
fi
# Шаг 46 (находка 3 ревью): Caddyfile СЕРВЕРА в CI подменяется http-вариантом, поэтому его адреса сайтов, глобальный блок
# и импорт общих частей разбираются отдельно — тем же образом Caddy, что в профиле, с заполнителями вместо домена
# Шаг 56 (ревью шага 54, находка 14): GnuPG в ЗАКРЕПЛЁННОМ образе копии базы — запуском, а не чтением Dockerfile. Образ берётся из
# профиля production (сервис backup), пользователь — тот же 1000:1000; шифрование — теми же флагами, что backup-loop.sh (открытый ключ
# файлом), расшифровка — одноразовой парой. Прошли байты туда и обратно — копия в работе зашифруется
echo "== gpg в образе копии базы"
backup_image="$(awk '/^  backup:/{f=1} f && /image:/{print $2; exit}' deploy/production/compose.yaml)"
if docker run --rm --user 1000:1000 -e HOME=/tmp "$backup_image" bash -c '
    set -euo pipefail
    export GNUPGHOME="$(mktemp -d)"
    gpg --batch --pinentry-mode loopback --passphrase "" --quick-gen-key "repracer backup smoke <backup-smoke@example.invalid>" default default never 2>/dev/null
    gpg --batch --armor --export backup-smoke@example.invalid > "$GNUPGHOME/pub.asc"
    printf "repracer-backup-smoke" | gpg --batch --no-tty --quiet --trust-model always --recipient-file "$GNUPGHOME/pub.asc" --encrypt --output "$GNUPGHOME/x.gpg"
    head -c 5 "$GNUPGHOME/x.gpg" | grep -q PGDMP && exit 3
    gpg --batch --no-tty --quiet --pinentry-mode loopback --passphrase "" --decrypt "$GNUPGHOME/x.gpg"' | grep -qx 'repracer-backup-smoke'; then
  echo "   gpg: образ $backup_image шифрует и расшифровывает (флаги backup-loop.sh)"
else
  echo "   gpg: в образе $backup_image шифрование копии НЕ работает"
  failed=1
fi

# Шаг 217.3: рабочий образ работает от uid 1000 и читает файл секрета 600 этого владельца; положительный контроль — другой uid его не
# читает (иначе права не проверяются вовсе и подъём профиля ниже ничего не доказывает)
echo "== рабочий образ: пользователь и файл секрета 600"
docker build -q -t repracer-node-runtime:smoke deploy/runtime > /dev/null
read_secret='process.stdout.write(require("fs").readFileSync("/run/secrets/probe", "utf8").slice(0, 8))'
runtime_uid="$(docker run --rm repracer-node-runtime:smoke id -u)"
if [ "$runtime_uid" = 1000 ] && docker run --rm -v "$SECRETS/mail_api_key:/run/secrets/probe:ro" repracer-node-runtime:smoke node -e "$read_secret" | grep -qx 'syn-mail'; then
  echo "   рабочий образ: uid 1000, файл секрета 600 владельца 1000 прочитан"
else
  echo "   рабочий образ: uid $runtime_uid — файл секрета 600 владельца 1000 НЕ прочитан"
  failed=1
fi
if docker run --rm --user 1001:1001 -v "$SECRETS/mail_api_key:/run/secrets/probe:ro" repracer-node-runtime:smoke node -e "$read_secret" > /dev/null 2>&1; then
  echo "   контроль: процесс другого uid прочитал файл секрета 600 — права в проверке не действуют"
  failed=1
fi

echo "== caddy validate: deploy/production/Caddyfile"
if docker run --rm -v "$PWD/deploy/production:/etc/caddy:ro" -v "$PWD/apps/landing:/srv/landing:ro" \
    -e REPRACER_DOMAIN=example.invalid -e REPRACER_ACME_EMAIL=ci@example.invalid -e REPRACER_LANDING_PUBLIC=off \
    -e REPRACER_LANDING_DEMO_EN=/#demo-soon -e REPRACER_LANDING_DEMO_DE=/de/#demo-soon \
    -e REPRACER_LANDING_CONTACT_EN=/#contact-soon -e REPRACER_LANDING_CONTACT_DE=/de/#contact-soon \
    caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; then
  echo "   Caddyfile сервера разобран"
else
  echo "   Caddyfile сервера НЕ разбирается"
  failed=1
fi
echo "== production (прокси + консоль)"
PROD=(-f deploy/production/compose.yaml -f deploy/ci/production.override.yaml)
prod_env=("REPRACER_SECRETS_DIR=$SECRETS" "REPRACER_BACKUP_DIR=$SECRETS" "REPRACER_DOMAIN=localhost" "REPRACER_ACME_EMAIL=ci@example.invalid"
  # Шаг 40 [Р-165]: панель оператора поднимается вместе с профилем — со своим входом и своим портом
  "REPRACER_OPERATOR_OIDC_ISSUER=https://identity.example.invalid" "REPRACER_OPERATOR_OIDC_AUDIENCE=repracer-operator"
  "REPRACER_OPERATOR_OIDC_JWKS_URL=https://identity.example.invalid/keys" "REPRACER_OPERATOR_OIDC_CLIENT_ID=000000000000000003@repracer"
  "REPRACER_OPERATOR_INVITATION_URL=https://app.example.invalid/invite"
  # Шаг 44 [Р-180]: промышленный профиль консоли без поставщика identity не поднимается — значения ZITADEL-вида
  "REPRACER_CONSOLE_OIDC_ISSUER=https://pilot.zitadel.example.invalid" "REPRACER_CONSOLE_OIDC_AUDIENCE=000000000000000001"
  "REPRACER_CONSOLE_OIDC_JWKS_URL=https://pilot.zitadel.example.invalid/oauth/v2/keys" "REPRACER_CONSOLE_OIDC_CLIENT_ID=000000000000000002@repracer"
  # Шаг 49 [Р-192]: приёмник eBay Account Deletion — адрес, как его зарегистрировали бы в портале eBay
  "REPRACER_EBAY_DELETION_ENDPOINT=https://app.example.invalid/ebay/account-deletion" "REPRACER_EBAY_DELETION_ENVIRONMENT=PRODUCTION"
  "REPRACER_EBAY_DELETION_CLIENT_ID=syn-ebay-client-ci")
# Шаг 197.1: Compose складывает списки ports надстройки с базой, если не `!override`. В CI ни один порт профиля не публикуется мимо
# loopback — иначе подъём зависит от того, свободен ли 443 раннера («address already in use», красный полный прогон шага 197).
# То же держит правило репозитория; здесь — итог настоящего Compose раннера
outward="$(env "${prod_env[@]}" docker compose "${PROD[@]}" config --format json | node -e '
  const c = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  const out = Object.entries(c.services ?? {}).flatMap(([s, v]) => (v.ports ?? []).filter((p) => p.published && p.host_ip !== "127.0.0.1").map((p) => `${s} ${p.host_ip ?? "0.0.0.0"}:${p.published}`));
  process.stdout.write(out.join(", "));')"
if [ -n "$outward" ]; then echo "   в CI порт профиля production опубликован не на loopback: $outward"; failed=1; fi
env "${prod_env[@]}" docker compose "${PROD[@]}" up -d
prod_ok=0
# Демо-тенант заводится при старте консоли: 200 предложений с конкурентами — это минуты, а не секунды
for _ in $(seq 1 "${CONSOLE_WAIT_SECONDS:-420}"); do
  if curl -sf "http://127.0.0.1:9467/healthz" > /dev/null; then prod_ok=1; break; fi
  sleep 1
done
if [ "$prod_ok" = 1 ]; then
  echo "   console: /healthz ответил 200"
  if node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/console-guest-walk.mjs http://127.0.0.1:8080; then
    echo "   production: путь гостя пройден через прокси"
  else
    echo "   production: путь гостя НЕ пройден"
    env "${prod_env[@]}" docker compose "${PROD[@]}" logs --tail 120
    failed=1
  fi
  # Шаг 217.3: процессы профиля работают в образе без менеджеров пакетов (deploy/runtime/Dockerfile) — проверка в работающих контейнерах
  for svc in console bulk-worker; do
    if env "${prod_env[@]}" docker compose "${PROD[@]}" exec -T "$svc" sh -c 'for t in npm npx corepack yarn yarnpkg; do if command -v "$t"; then exit 1; fi; done'; then
      echo "   $svc: в работающем контейнере нет npm, npx, corepack и yarn"
    else
      echo "   $svc: в работающем контейнере НАЙДЕН менеджер пакетов (путь выше) — рабочий образ не из deploy/runtime/Dockerfile"
      failed=1
    fi
  done
  # Шаг 46 [Р-184, Р-185]: лендинг отдаёт ТОТ ЖЕ прокси с корня домена (в CI — по заголовку Host домена `localhost`):
  # те же байты, что в репозитории, обе языковые версии, перенаправления «скоро», политика содержимого, 404 на чужое
  if node scripts/landing-check.mjs http://127.0.0.1:8080 localhost; then
    echo "   production: лендинг отдан прокси"
  else
    echo "   production: лендинг НЕ отдан прокси как в репозитории"
    env "${prod_env[@]}" docker compose "${PROD[@]}" logs --tail 60 proxy
    failed=1
  fi
  # Шаг 49 [Р-192]: приёмник eBay Account Deletion отвечает на challenge ЧЕРЕЗ ПРОКСИ — так, как его проверит eBay при
  # подписке: 200, application/json и хэш кода, проверочного токена и зарегистрированного адреса
  del_ok=0
  for _ in $(seq 1 "${DELETION_WAIT_SECONDS:-60}"); do
    if curl -sf "http://127.0.0.1:9470/healthz" > /dev/null; then del_ok=1; break; fi
    sleep 1
  done
  expected_challenge="$(node -e "process.stdout.write(require('crypto').createHash('sha256').update('ci-49' + process.argv[1] + 'https://app.example.invalid/ebay/account-deletion').digest('hex'))" "$ebay_verification_token")"
  challenge="$(curl -s -D - 'http://127.0.0.1:8080/ebay/account-deletion?challenge_code=ci-49' || true)"
  if [ "$del_ok" = 1 ] && printf '%s' "$challenge" | grep -qi 'content-type: application/json' && printf '%s' "$challenge" | grep -q "\"challengeResponse\":\"$expected_challenge\""; then
    echo "   ebay-account-deletion: challenge через прокси — 200 и верный хэш [Р-192]"
  else
    echo "   ebay-account-deletion: challenge через прокси НЕ ответил верным хэшем"
    printf '%s\n' "$challenge" | head -12
    env "${prod_env[@]}" docker compose "${PROD[@]}" logs --tail 60 ebay-account-deletion
    failed=1
  fi
  # Шаг 40 [Р-165]: панель жива на СВОЁМ порту и недостижима через публичный прокси — иначе «не публичная» было бы словом
  op_ok=0
  for _ in $(seq 1 "${OPERATOR_WAIT_SECONDS:-90}"); do
    if curl -sf "http://127.0.0.1:9471/healthz" > /dev/null; then op_ok=1; break; fi
    sleep 1
  done
  if [ "$op_ok" = 1 ]; then
    echo "   operator: /healthz ответил 200"
    # Находка 2 ревью шага 40: кодом ответа это не проверяется — панель и БЕЗ токена отвечает 401, и «не 200» было бы
    # истинно даже стоя за прокси. Ищем ОТПЕЧАТОК самой панели: `NO_TOKEN` встречается в репозитории один раз
    # (apps/operator/server/panel.ts), а `operator panel` — только в её странице
    through_proxy="$(curl -s -i http://127.0.0.1:8080/api/operator/tenants || true)$(curl -s http://127.0.0.1:8080/ || true)"
    if printf '%s' "$through_proxy" | grep -qE 'NO_TOKEN|operator panel'; then
      echo "   operator: панель ОТВЕЧАЕТ через публичный прокси — этого быть не должно [Р-165]"
      failed=1
    else
      echo "   operator: через публичный прокси панели нет [Р-165]"
      # Положительный контроль к проверке выше: на СВОЁМ порту тот же адрес отвечает отпечатком панели
      if curl -s http://127.0.0.1:4327/api/operator/tenants | grep -q 'NO_TOKEN'; then
        echo "   operator: на своём порту отпечаток панели виден — проверка выше способна покраснеть"
        # Шаг 54 (OQ-227): и по ВНЕШНЕМУ адресу машины панель недостижима — порт слушает только loopback. Положительный
        # контроль — ответ на 127.0.0.1 строкой выше: тот же запрос по внешнему адресу обязан остаться без отпечатка
        ext_ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
        # Шаг 55 (ревью шага 54, находка 15): положительный контроль на ТОМ ЖЕ внешнем адресе — слушатель на 0.0.0.0 обязан ответить.
        # Иначе адрес, по которому не отвечает ничто (не тот интерфейс, фильтр), делал проверку ниже зелёной всегда
        control_ok=0
        if [ -n "$ext_ip" ]; then
          ext_control="$(mktemp -d)" && printf 'ext-control-ok' > "$ext_control/index.html"
          python3 -m http.server 4399 --bind 0.0.0.0 --directory "$ext_control" > /dev/null 2>&1 &
          control_pid=$!
          for _ in $(seq 1 20); do
            if curl -s --max-time 2 "http://$ext_ip:4399/" | grep -q 'ext-control-ok'; then control_ok=1; break; fi
            sleep 0.5
          done
          kill "$control_pid" 2>/dev/null || true
        fi
        if [ -z "$ext_ip" ] || [ "$control_ok" != 1 ]; then
          echo "   operator: внешний адрес машины ($ext_ip) не отвечает даже контрольному слушателю — недостижимость панели извне не проверена"
          failed=1
        elif curl -s --max-time 3 "http://$ext_ip:4327/api/operator/tenants" | grep -q 'NO_TOKEN'; then
          echo "   operator: панель ОТВЕЧАЕТ по внешнему адресу машины — порт опубликован не только на loopback (OQ-227)"
          failed=1
        else
          echo "   operator: по внешнему адресу машины панели нет (OQ-227)"
        fi
      else
        echo "   operator: отпечаток панели не найден и на СВОЁМ порту — проверка непубличности ничего не значит"
        failed=1
      fi
    fi
  else
    echo "   operator: /healthz не ответил за ${OPERATOR_WAIT_SECONDS:-90} с"
    env "${prod_env[@]}" docker compose "${PROD[@]}" logs --tail 120 operator
    failed=1
  fi
else
  echo "   console: /healthz не ответил за ${CONSOLE_WAIT_SECONDS:-420} с"
  env "${prod_env[@]}" docker compose "${PROD[@]}" logs --tail 120
  failed=1
fi
env "${prod_env[@]}" docker compose "${PROD[@]}" down -v --remove-orphans > /dev/null 2>&1 || true

for stack in "${started[@]}"; do
  IFS='|' read -r name compose override extra <<< "$stack"
  # shellcheck disable=SC2086
  env "${common_env[@]}" $extra docker compose -f "$compose" -f "$override" down -v --remove-orphans > /dev/null 2>&1 || true
done

if [ "$failed" = 1 ]; then
  echo "DEPLOY SMOKE RED: не все процессы развёртывания поднялись"
  exit 1
fi
echo "DEPLOY SMOKE: три процесса и профиль production поднялись; гость прошёл путь через прокси"
