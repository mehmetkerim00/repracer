# Шаг 208: сайт tmprice.com — исправлена неправда о продукте, свой шрифт, favicon и превью ссылки

Решение владельца 2026-12-14. Только исправление неправды, без редизайна:

- замены 1–12 из списка расхождений шага 207, на английском, дословно как предложены;
- шрифт Schibsted Grotesk — свой, с сайта, без Google Fonts;
- favicon и превью ссылки (og): заголовок, описание, картинка из существующего скриншота Amazon US;
- Privacy Policy от 29.10 не трогать: её правят юристы, расхождения — в пакет Мердану;
- скриншоты с walmart.com и ebay.com не переснимать — это редизайн;
- выкладка — после того, как владелец посмотрит diff текстов.

## Что заменено

Было — дословно со страницы выкладки `6168c388` (шаг 207). Стало — `apps/site/index.html` (diff шага).

| № | Где | Было | Почему неправда |
|---|---|---|---|
| 1 | первый абзац, description | «…your Amazon products… eBay and Walmart are in testing.» | MVP — только Amazon US, eBay и Walmart заморожены [Р-251] |
| 2 | первый абзац | «No black box. No accidental losses.» | цена ниже пола поднимается лестницей и остаётся ниже пола до последней ступени [Р-208, Р-212] |
| 3 | «Built for sellers…», первый пункт | «Impossible to sell at a loss by accident … explicit signed confirmation» | лестница; распродажа — подтверждение и второй фактор, подписи нет [Р-227] |
| 4 | «How a pilot starts», шаг 2 | «One switch starts sending prices … no exceptions.» | бой на пилоте открываем мы (страж [Р-247]), перевод — второй фактор и набранное имя аккаунта [Р-170]; ступень лестницы и распродажа — исключения из пола |
| 5 | цитата | «…physically unable to sell at a loss without your signature.» | то же, что 3 |
| 6 | «Every price comes with its decision record» | «Kept for good; the competitor figures inside it are kept for 18 months.» | квитанция в консоли — 30 суток, таблица конкурентов — 30 суток [Р-218]; вечно — ядро решения, пока жив workspace [Р-201] |
| 7 | пункт журнала | «A permanent journal … Export any screen to CSV or Excel.» | остановки и смены ролей — 18 месяцев (`audit.audit_event`) |
| 8 | «The whole store on one screen» | «Any screen exports to CSV or Excel exactly as you see it.» | выгрузка — шесть экранов [Р-229] |
| 9 | пункт остатков | «One shared pool feeds every channel…» | канал один; запись количества — только FBM и только после подтверждения владельца [Р-202]; FBA — только чтение [Р-196] |
| 10 | пункт Buy Box | «…then step back up while you hold it.» | подъём при удержании — флагом, по умолчанию выключен [Р-219] |
| 11 | пункт рамок | «Your min/max and the channel’s own price bounds sit side by side…» | значения рамок Amazon настоящий адаптер не читает (A-30): предложение помечается и цен не получает [Р-250] |
| 12 | «How a pilot starts», шаг 3 | «One button stops everything … instantly, with a note on the permanent record.» | кнопка останавливает изменения цен, не остатки; снятие — со вторым фактором [Р-257] |

Заголовки, которые не были неправдой, не менялись. Например, «Your floors next to the marketplace’s»: рамки канала стоят рядом с нашими на странице пола [Р-233].

## Шрифт

Google Fonts убран: страница грузила CSS с `fonts.googleapis.com` и файлы с `fonts.gstatic.com`, то есть адрес каждого посетителя уходил Google. Опубликованная Privacy об этом молчит.

Теперь пять весов, которые страница использует (400, 500, 700, 800, 900), лежат в `apps/site/assets/fonts/`, подмножество `latin`. Источник тот же, что у консоли (шаг 167): npm-пакет `@fontsource/schibsted-grotesk@5.3.0`, SHA-256 архива `2dd3c8fc0a5f5731bf5e01904fef6ce67aad9b00873ca7a1b4c731c46d003acd` — совпал с `apps/console/src/fonts/SOURCE.md`. Файлы взяты из пакета без изменений; вес 600 из того же пакета побайтно равен файлу консоли. Лицензия SIL OFL 1.1 — `OFL-SchibstedGrotesk.txt` лежит рядом со шрифтами (OFL требует распространять шрифт вместе с ней); это тот же файл, что у консоли.

| Файл | Байт | SHA-256 |
|---|---|---|
| `schibsted-grotesk-latin-400-normal.woff2` | 24 344 | `437cd97c802be9f10f60b4db8a723261e5c35dfe1529de0562981871028bd670` |
| `schibsted-grotesk-latin-500-normal.woff2` | 25 220 | `83c497a1c028bfc2ae231f88c49ec7da542e1e4bbdfe23ad207a6dbb91d4f15d` |
| `schibsted-grotesk-latin-700-normal.woff2` | 25 148 | `d656a2dcc2bf850a9af5156f2de42f6051facfbaa8d5790cf31159de39bc2568` |
| `schibsted-grotesk-latin-800-normal.woff2` | 25 104 | `46876fbd58d448ffabbffca1598e18cf25546e57d9b5e4b95ac576f935465292` |
| `schibsted-grotesk-latin-900-normal.woff2` | 24 328 | `86847b6de2f28614ffe373312e1ccb7e01420a0d6ac2b052bc8f94d43eb64c23` |
| `OFL-SchibstedGrotesk.txt` | — | `15222412a95d70042e66e79bfb3b985653e0693e4d41703bc131bee9c5aa1aa7` |

`unicode-range` — тот же, что у консоли. Знаки вне подмножества (например «✓» в пунктах) рисует системный шрифт, как и раньше: в Schibsted Grotesk их нет.

## Favicon и превью ссылки

- **Favicon.** `favicon.svg` — знак из шапки сайта (та же линия и точки, те же цвета) на квадрате цвета шапки `#0F2B1D`. Рядом `favicon-32.png` для браузеров без SVG и `apple-touch-icon.png` 180 × 180 (квадрат во всю площадь: iOS скругляет углы сам). Растры отрисованы из того же SVG безголовым Chrome.
- **Превью.** og:title — прежний `<title>`, og:description — новое description, og:image — `https://tmprice.com/assets/og-image.jpg`, плюс `twitter:card = summary_large_image`.
- **Картинка превью.** Кадр 1200 × 630 из `assets/protections.webp`. Только на этом скриншоте сайта нет чужих каналов: все строки — amazon.com. На `decision-hero` и `decision-full` источник — «Walmart, Buy Box request», на Offers — walmart.com вперемешку с amazon.com. Кадр — верх скриншота во всю ширину (2880 × 1512 в масштабе 2), уменьшенный до 1200 × 630, JPEG 85 %, 171 951 байт. В кадре видна пометка «Demo store (simulator)»; подпись на сайте и так говорит, что скриншоты — из демо.

## Что не менялось

- **Privacy Policy от 29.10.** Раздел `#privacy` байт в байт тот же, что в выкладке `6168c388`: SHA-256 раздела `dbb7857e…` держит тест.
- **Скриншоты.** На них по-прежнему видны walmart.com и ebay.com — переснимет редизайн.
- **Вёрстка и стили** — без изменений, кроме правил `@font-face`.
- **Cloudflare.** Pages, DNS и зона на этом шаге не трогались.
- **Проверка права на выкладку.** Токен Cloudflare получает токен загрузки Pages (`GET …/pages/projects/tmprice/upload-token` → 200). Право записи есть, значит выкладка возможна без расширения прав. Токен загрузки не печатался и не использовался.

## Правило

`scripts/test/site.test.ts` [Р-146] держит три вещи:

1. Исправленные утверждения не возвращаются (раздел Privacy исключён).
2. Страница не грузит чужих ресурсов: внешние адреса — только `mailto` и метаданные превью на сам сайт.
3. Каждая ссылка на свой файл ведёт на файл в `apps/site/`, у шрифта рядом лицензия, есть favicon и превью.

У каждого правила своя порча и своя причина [Р-94]. Отдельный тест держит раздел Privacy байт в байт.

**Красное сначала:** правило на странице шага 207 — 23 находки:

- 15 исправленных утверждений;
- 3 внешних адреса Google Fonts;
- 4 нет метаданных превью;
- нет favicon.

На новой странице — 3 из 3.

## Вес

`index.html` — 21 048 байт (было 17 098). Шрифты — пять файлов по 24–25 КБ со своего домена, вместо CSS Google и файлов `fonts.gstatic.com` (около 125 КБ). Картинки страницы те же; `og-image.jpg` браузер не грузит — его берут только мессенджеры и соцсети.

Снимки страницы после правок (локальный сервер, 1440 и 375) — вне репозитория, у владельца.
