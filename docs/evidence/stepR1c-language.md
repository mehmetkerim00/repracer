# Шаг R1c (трек R): язык продавца

**Основание:** спецификация редизайна консоли (трек R), утверждена владельцем 15.12.2026, раздел 1.4. Ветка `r1c-language` от
`r1b-status-line`. По правилу трека в main и на QA-A она попадает только после отчёта Мердану 18 декабря и слова владельца.

Шаг идёт двумя коммитами:
1. **Язык** — этот документ: восемь переписываний «до → после», одно имя квитанции, строка про английские заголовки — в меню
   Export, подзаголовок страницы — одна строка.
2. **[Мердан]** — переименования из таблицы спеки и подписи полей 13/500 (отменяют одобренное им #13). Они идут отдельным
   коммитом с таблицей для Мердана и попадают в main только после его «да».

## Спецификация до правки (Р-254)

**Восемь переписываний** — дословно из спеки, на английском; DE, ES и FR — своими словами каждого языка.

| № | Было | Стало |
|---|---|---|
| 1 | «Counted in the last 24 hours. We have no earlier visit…» | «Last 24 hours · from Dec 14, 2026, 12:00 UTC−5» — одной строкой, заметки нет |
| 2 | «Next step: Stock source connected (0 of 1)» | «Next step: connect a stock source (file or Inbound API)» |
| 3 | «Not sent: this channel account is in shadow mode, so nothing is sent…» | «Shadow mode: prices are calculated, not sent. Start sending in Shadow mode.» |
| 4 | «Amazon Automate Pricing is on for this offer. TMPrice does not change its price…» | «Amazon Automate Pricing is on, so we don’t change this price. Turn it off in Seller Central, then Resume.» |
| 5 | «Not sent — shadow mode: $14.00: held by shadow mode (not sent)» | «Not sent (shadow mode)» и «Store price stays $18.50.» |
| 6 | «Target $12.49 is below your minimum price — capped at $14.00.» | «Wanted $12.49, capped at your $14.00 minimum.» |
| 7 | «No decision was computed for this offer in the last 7 days.» и абзац | «No price check in the last 7 days.»; почему пропускаем — строкой; что запускает проверку — по раскрытию |
| 8 | «110 price reductions prevented by your floor…; $175.60 in aggregate proposed price differences» | «Your floor blocked 110 price cuts on 11 SKUs: $175.60 total gap, not profit» |

Пояснения к таблице:
- **№ 2.** Шаг пути называется действием. «(0 of 1)» убрано: ход показывается, только когда что-то уже сделано, например
  «(150 of 200)».
- **№ 5.** Станция отправки квитанции в тени: заголовок станции — «Not sent (shadow mode)», итог — цена магазина. Цена
  магазина берётся из горячего намерения (3 дня, Р-28), как во фразе шага 193. Без намерения итог — «Your store price did not
  change.», суммы не выдумываются.
- **№ 7.** Что запускает проверку цены, свёрнуто под «What starts a price check».
- **№ 8.** Сумма — разница предложенных цен, «not profit» (шаг 144). Период называет поле Period над отчётом.

**Одно имя квитанции — «Why this price».** «Open the full receipt» и «Show the receipt of this decision» на экране «Why didn’t my
price change?» стали «Open “Why this price”» и «Show “Why this price”»; на других языках — их название экрана. «Decision
path» в Protections — переименование из таблицы, оно во втором коммите.

**Строка «Column headers in the file are always in English» — один раз, в меню Export.** Было: строка под рядом фильтров на
каждом экране с выгрузкой. Стало: поле «Export» с кнопкой «Choose a format ▾» по образцу «Columns» на Offers. В открытом меню —
CSV, XLSX и эта строка. Выбор формата закрывает меню. На Offers две выгрузки, строка — только в первом меню: правило шага 153
не даёт фразе стоять на экране дважды.

**Подзаголовок страницы — одна строка или ничего.** Ширина подзаголовка — 860 px, около 120 знаков. Пять подзаголовков были
длиннее, теперь — короткая фраза, остальное за «Learn more» (компонент `Intro`):
- Stop pricing;
- Protections (обе вкладки);
- Shadow mode;
- Inventory;
- Omnibus (только ЕС).

## Красное сначала

**Модель** — `packages/console-model/src/r1c-language.test.ts`, 8 тестов. На коде R1b — **8 из 8 красные**, каждый на
утверждении:
- пункт 2 — «Stock source connected» вместо «connect a stock source…»;
- пункт 5 — `['Not sent — shadow mode', '$14.00: held by shadow mode (not sent)']`;
- правило «в английском словаре нет слова receipt» — «Open the full receipt».

Первая редакция правила про «receipt» ловила имя ключа `openReceipt`. Теперь правило смотрит только тексты в кавычках.

**Браузерный смоук** «step R1c (track R, spec 1.4)». На коде R1b (копия R1b с новым файлом смоука):
- строка про заголовки стоит на странице на семи экранах из восьми; на восьмом, Stop pricing, журнал свёрнут;
- меню Export нет нигде;
- подзаголовок в две строки и больше — Protections (обе вкладки), Inventory, Omnibus, Stop pricing.

Первая редакция смоука падала исключением (меню нет — `closest('details')` даёт null), а не утверждением. Теперь отсутствие
меню — находка.

**Правило строк подзаголовка.** Первая редакция считала строки по высоте абзаца. Кнопка «Learn more» выше строки текста,
поэтому одна строка считалась двумя. Теперь строки считаются по прямоугольникам текста. На коде R1b правило по-прежнему
находит пять многострочных подзаголовков — зубы на месте.

## Изменённые ожидания старых тестов

Тексты поменяла спека 1.4, проверки не ослаблены — они смотрят на новые слова.

**Модель:**
- `console-model.test.ts` и `clearance.test.ts` — строка пола, EN и DE. Числа прежние: «2 cuts on 1 SKU» — в фикстуре одно
  предложение.

**Консоль без базы** — `console.test.ts`:
- шаг 172 — у первого окна заметки нет, строка «Last 24 hours · from …»;
- шаг 169 — «Show “Why this price”».

**Браузерный смоук:**
- шаг 172 — без прежнего визита строка окна «Last 24 hours · from …»;
- шаг 169 — первые три слова «No price check»; раскрытие «What starts a price check» есть и свёрнуто.

**PostgreSQL** — `qa-scenarios-live.pg.test.ts`: текст Automate Pricing (полный CI).

## Проверки

- **Модель:** 187 из 187.
- **Консоль без базы:** 113 из 113.
- **Типы:** 0 ошибок.
- **Правила репозитория:** 32 из 32.
- **Полнота сборки:** 294 файла, 0 вне сборки.
- **Смоук по задетым тестам:** R1c, 104 (D), 105, 153, 154, 157, 169, 172, 85 — 9 из 9.
- **Полный смоук:** 83 из 83.

# Второй коммит [Мердан]: переименования спеки 1.4 и подписи полей 1.1

Эти правки меняют одобренное Мерданом (#13, #18, имена станций квитанции). Коммит лежит на ветке и попадает в main только после
его «да». Таблица для него — [docs/qa/R1-CHANGES-FOR-MERDAN.md](../qa/R1-CHANGES-FOR-MERDAN.md): английский, без идентификаторов,
вместе с пунктом R1b о причинах на строке состояния.

## Спецификация до правки (Р-254)

**Таблица переименований 1.4.** EN — дословно из спеки; DE, ES, FR — своими словами каждого языка:

| Было | EN | DE | ES | FR |
|---|---|---|---|---|
| Input check | Data checks | Datenprüfung | Revisión de datos | Contrôle des données |
| Plausibility anchors | Sanity checks | Plausibilitätsprüfung | Comprobaciones de coherencia | Contrôles de cohérence |
| Price Gate | Safety checks | Sicherheitsprüfung | Controles de seguridad | Contrôles de sécurité |
| Effective floor (шапка колонки Offers) | Floor | Untergrenze | Piso | Plancher |
| Decision path | Why this price | Warum dieser Preis | Por qué este precio | Pourquoi ce prix |
| Interventions 7d | с карточек пространств убрано | | | |

Пояснения:
- **Floor.** У шапки колонки появилась подсказка «the highest of your minimum price, margin floor and break-even». Подсказку
  показывает новый необязательный `hint` у `ColHead`. На странице пола «Effective floor» остаётся: спека меняет только шапку колонки.
- **Фразы.** Предложения со старыми именами говорят новыми: «Rejected by the safety checks», «your bounds and the data checks».
- **Ссылка на квитанцию** («Decision path» в Protections и Price changes) — тем же словом, что экран квитанции, `trace.why`.
- **Interventions 7d.** Показатель снят с карточки пространства в `App.tsx`. Число в ответе сервера осталось: экран его не
  показывает. Функция словаря `app.counts`, которую не вызывал никто, удалена на четырёх языках: в ней тоже были «вмешательства».

**Подпись поля 1.1 — «13/500 приглушённая».** В Primer 13 px нет; рядом 12 px (`--base-text-size-xs`) и 14 px
(`--base-text-size-sm`). Взято 14 px: это размер, который Мердан одобрил в #13 («подпись не мельче названия предложения»).
Меняются вес — 600 → 500 (`--weight-medium`, Primer `--base-text-weight-medium`) — и цвет — `--text` → `--text-2`. Контраст
`--text-2` к фону, поверхности и приглушённой поверхности ≥ 4,5:1 держит тест токенов (шаг 167) в светлой и обеих тёмных темах.

## Глоссарий

С шага 174 «Price Gate» был разрешённым именем станции квитанции, а голое «Gate» — запрещённым. Теперь «Gate» запрещено везде,
включая «Price Gate», на четырёх языках (`GLOSSARY_FORBIDDEN`, `console-model.test.ts`). «Price Gate» убрано из списка слов,
которые испанский и французский словари пишут как английский. Таблица имён — в [docs/console-glossary.md](../console-glossary.md),
раздел «Имена проверок».

## Красное сначала

**Модель** — `packages/console-model/src/r1c-renames.test.ts`, 4 теста. На коде первого коммита R1c — **4 из 4 красные**:
- станции квитанции — `['Eingangsprüfung', 'Plausibilitätsanker', 'Price Gate']`;
- подсказки колонки нет (`undefined`);
- ссылка — «Entscheidungsweg», а не «Warum dieser Preis»;
- старые имена в 18 текстах немецкого словаря.

**Правило глоссария** на прежних словарях — красное: «Price Gate» в EN, DE, ES, FR.

**Браузерный смоук шага 198** с новым ожиданием #13 на прежнем CSS — красный в обеих темах, при 1440 и 375:
`{"size":14,"weight":600,"color":"rgb(26, 31, 28)"}`.

## Изменённые ожидания старых тестов

Тексты поменяла спека 1.4, проверки не ослаблены — они смотрят на новые слова:
- `console-model.test.ts`: «Price Gate» теперь нарушение глоссария на четырёх языках; новые имена — не нарушение;
- `console.test.ts`: станции квитанции — новые имена; шапка Offers — «>Floor<» и подсказка шапки;
- смоук шага 193: на карточке пространства две подписи, «Offers» и «Price checks 24h»;
- смоук шага 198: подпись поля 14 px, вес 500, приглушённый цвет;
- синтетический текст отказа в мире смоука — «the safety checks refused it»; «Price Gate» убрано из имён, которые смоук не
  требует переводить.

**Вне консоли не менялось.** Подпись скриншота на сайте tmprice.com (`apps/site/index.html`, alt) называет прежние имена —
«input check», «plausibility anchors», «price gate». Сайт правится только вместе с выкладкой и с одобрения владельца. Подпись
меняется вместе со скриншотом в редизайне сайта (шаг 212, после 18 декабря). Внутренние имена в коде и комментариях
(`price-gate`, `GATE`) — не слова продавца, они не меняются.

## Проверки второго коммита

- **Модель:** 191 из 191 (новый файл — 4 теста).
- **Консоль без базы:** 113 из 113.
- **Типы:** 0 ошибок.
- **Правила репозитория:** 32 из 32.
- **Полнота сборки:** 295 файлов, 0 вне сборки.
- **Смоук по задетым тестам:** 193 (п. 2), 198, R1c — 3 из 3.
- **Полный смоук:** 83 из 83.

## Снимки R1b и R1c

`docs/evidence/stepR1bc-ux/`, 44 файла. R1b и R1c лежат стопкой на одной ветке, поэтому снимки общие:
- **до** — состояние после R1a (`4529d5d6`);
- **после** — вершина R1c (`cdc05310`).

Экраны: Overview, Price changes, Offers, Why this price, Why didn’t my price change, Protections, All workspaces — каждый
1440 светлая, 1440 тёмная и 375. У квитанции ещё пара `…-stations`: станции 5 и 6 (Price Gate → Safety checks, станция
отправки в тени). Демо США с прожатой неделей, ошибок страницы 0.

Что видно на парах:
- **R1b.** Строка состояния — одна запись на аккаунт и одна плашка «N offers need you →». Карточки «Is everything working?» на
  Overview нет. На 375 в шапке — пространство и экран, полоса демо — одной строкой «Synthetic data», строка состояния свёрнута.
- **R1c.** «Last 24 hours · from …» одной строкой. Станции квитанции — Data checks, Sanity checks, Safety checks, «Not sent
  (shadow mode)» и «Store price stays $18.50». На Offers — меню «Choose a format ▾» вместо строки про заголовки, шапка
  «Floor», подписи полей приглушённые. Строка пола Protections — «Your floor blocked 110 price cuts on 11 SKUs: $175.60 total
  gap, not profit». На карточках пространств две цифры.

**Замечено, не R1.** На Protections подписи Period и Export стоят на разной высоте: у Period есть строка под полем. Так было
и до R1c (снимок «до»). Это пункт R6 (Protections).
