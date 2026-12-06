# Шаг 194: подготовка к 19 декабря — лимит авторизаций Draft, QA-B без машины

Дата: 2026-12-06. Кода и миграций нет. Ничего не куплено, боевых записей нет, IAM и приложение Amazon не менялись.

## 1. Draft-приложение Amazon — не блокер (решение владельца 2026-12-06)

Вопрос: может ли внешний продавец авторизовать наше публичное приложение в состоянии Draft через наш сайт, и сколько таких
авторизаций. Ответ — да, до 25 у продавцов; публикация в Appstore снимает предел. Страницы прочитаны 2026-12-06 с официального
сайта документации (markdown-версии страниц, адрес + `.md`; хост `developer-docs.amazon.com` перенаправляет на `developer-docs.amazon`).

| Страница | Адрес | Дата на странице | SHA-256 прочитанного markdown |
|---|---|---|---|
| Authorization Limits | https://developer-docs.amazon/sp-api/docs/application-authorization-limits | `updatedAt: 2026-09-09T23:45:24.000Z` | `bc90ec7cdcc5329be0e06f8808d63629acf5d214c83a47863a34b5fd8ffd13ab` |
| Changelog «Application Authorization Limits and Listing Restrictions» | https://developer-docs.amazon/sp-api/changelog/application-authorization-limits-and-listing-restrictions | «Beginning April 25, 2022» | `62374fcc4d871d3f29074ffc4db91e74e9a6ef743bb775ffa1468e1afa940c63` |
| Website Authorization Workflow | https://developer-docs.amazon/sp-api/docs/website-authorization-workflow | `updatedAt: 2026-09-09T23:45:40.000Z` | `9c6bbf156f1dccd3f191ea737b7d3ae6613f921ddd0a50ca8cc340ab674af09c` |
| Selling Partner Authorizations FAQ | https://developer-docs.amazon/sp-api/docs/selling-partner-authorizations-faq | `updatedAt: 2026-11-18T21:07:06.000Z` | `8f94aa476d42b3e7fb09e745487b048dc5882c99279e840baac097d377566194` |

**Authorization Limits** — таблица:

> | Public (not listed on Selling Partner Appstore) | 10 | Seller: 25 <br/> Vendor: Unlimited |
> | Public (listed on Selling Partner Appstore)     | 10 | Unlimited                          |

и раздел «Public applications for sellers»:

> **Available authorization types:** The following OAuth flows: Selling Partner Appstore Authorization Flow or Website Authorization Flow.
>
> Unlisted applications: Maximum of 25 OAuth authorizations.

> After your application reaches its authorization limit, you can't add additional authorizations. To maintain flexibility, perform regular
> audits of your authorizations.

Где смотреть расход: «Solution Provider Portal: From the top navigation, choose **Develop Apps**» → «From the **Authorizations remaining**
table column, choose **View**».

**Changelog** (с 25 апреля 2022 года, все маркетплейсы):

> Public seller applications will be limited to 25 seller authorizations prior to listing on the Amazon Selling Partner Appstore. Once listed,
> this limit will be removed and applications can possess unlimited authorizations.

> This change applies to all marketplaces.

**Website Authorization Workflow** — Draft авторизуется с `version=beta` (так и строит наш адрес согласия при
`REPRACER_AMAZON_APP_DRAFT=on`):

> If you want to test an application that is in the `Draft` state, add `version=beta`. (You can also test without `version=beta`; in that
> case, you are authorizing the published version of your application.)

Публикация — листинг в Appstore:

> List your application in the Selling Partner Appstore, which changes its state from `Draft` to `Published`.

**Срок авторизации.** Отдельного срока для Draft страницы не называют. Общее правило FAQ:

> Amazon periodically deactivates application authorizations that have not been renewed by the selling partner in more than 365 days and
> have not made an API call within this time frame.

Пилот зовёт API каждые 31 с, поэтому правило его не касается.

**Не найдено на страницах:** сроки и порядок ревью при листинге в Appstore. Для пилота это не нужно: 25 авторизаций хватает.

Заметка о поиске: сводка поисковика утверждала, что «новая» страница даёт непубликованному приложению «Unlimited». Прочитанная
страница (`updatedAt` 2026-09-09) говорит «Unlimited» только у вендоров, у продавцов — 25. Верим странице, а не сводке.

**Чем подтверждается:** первым настоящим подключением продавца на QA-B. Строка в
[чеклисте первого живого аккаунта](../live-first-account-checklist.md), A1: Draft авторизован с `version=beta`, «Authorizations remaining»
уменьшилось на одну.

## 2. QA-B: бесплатная часть без машины

**Cloudflare (2026-12-06, через API, токен — файлом, значения не печатались).** Скрипт повторяемый: найденное не создаёт второй раз.
Сначала прогнан с `--dry-run`:

```
policy «QA-B testers»: would create (2 include rules copied from QA-A)
access app qa-b.tmprice.com: would create (idps like QA-A: 0)
tunnel repracer-qa-b: would create
dns qa-b.tmprice.com: none — left for machine day
```

Затем без него:

```
policy «QA-B testers»: created
access app qa-b.tmprice.com: created
tunnel repracer-qa-b: created
tunnel token: written to secrets/qa-b/tunnel.env (600)
route: qa-b.tmprice.com -> http://console:4319, access required true, aud matches app true
dns qa-b.tmprice.com: none — left for machine day
```

- Политика — копия правил «QA-A testers»; адреса тестировщиков не печатались.
- Приложение Access заведено раньше DNS, как у QA-A (`deploy/qa/README.md`, §5).
- Маршрут туннеля проверяет Access у `cloudflared` (`originRequest.access`, `audTag` — приложения QA-B). Всё остальное — 404.
- Без CNAME и без запущенного `cloudflared` ничего не обслуживается. CNAME — в день машины.

**ZITADEL — отдельный проект «TMPrice QA-B»** (решение владельца 2026-12-06).
- Аудитория токенов QA-B — свой проект, поэтому консоль и панель пилота их не примут (`aud`, `packages/identity/src/oidc.ts`).
- Заводит владелец в браузере: приложение консоли и приложение панели. README пилота, §12, п. 3.

**Проверки внешнего контроля QA-B** (`setup-heartbeats.mjs --stand qa-b`, 7 проверок).
- Ждут ключа API healthchecks.io, на машине его нет.
- Бесплатного уровня хватает: 20 проверок, у пилота и QA-B вместе 15.
- Новая проверка не шлёт писем до первой отметки.
