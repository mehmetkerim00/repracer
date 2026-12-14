// Узкие исключения блокирующей проверки уязвимостей рабочих зависимостей (scripts/audit-runtime.mjs, шаг 190.3).
// Исключение пропускает ТОЛЬКО названные предупреждения названного пакета, ТОЛЬКО пока пакет достижим названными путями и ТОЛЬКО
// до срока пересмотра включительно. Новое предупреждение, новый путь к пакету, истёкший срок — снова красная сборка.
// У каждого исключения — строка в docs/deferred.md с событием возврата (держит scripts/test/audit-runtime.test.ts).
export const AUDIT_EXCEPTIONS = [
  {
    package: 'tar',
    // Решение владельца 2026-12-02. Все tar 7.x уязвимы (выход за каталог распаковки через символические ссылки, зависания),
    // исправление — только 8.0.2+. tar 8 убрал потоки Node, а @mapbox/node-pre-gyp 2.0.3 распаковывает так:
    // `stream.pipe(tar.extract({ cwd, strip, onentry }))` — с tar 8 установка готового модуля Kafka сломалась бы.
    // tar загружает только node-pre-gyp — скрипт установки @confluentinc/kafka-javascript при `npm ci` распаковывает модуль
    // Confluent, скачанный с её адреса выпусков; рабочие процессы tar не загружают. Ни одна выпущенная версия node-pre-gyp
    // (2.0.3, tar ^7.4.0) и kafka-javascript (1.11.1, tar ^7.5.16) на tar 8 не перешла (проверено 2026-12-05, шаг 192.4, 2026-12-13, шаг 194.3,
    // и 2026-12-15, шаг 211). Шаг 211, решение владельца 2026-12-15: срок — 2027-03-31, пути прежние; условие «рабочие процессы tar не
    // загружают» держит тест (scripts/test/audit-runtime.test.ts, «step 211»). До первого перевода в бой установщик не запускается вовсе —
    // строка «npm audit (tar), шаг 190.3» в docs/deferred.md.
    until: '2027-03-31',
    deferred: 'npm audit (tar), шаг 190.3',
    requiredAncestor: '@confluentinc/kafka-javascript',
    allowedParents: ['@confluentinc/kafka-javascript', '@mapbox/node-pre-gyp'],
    // Все предупреждения tar из `npm audit --omit=dev --json` на 2026-12-02 (17 high и 1 moderate) и два high от 2026-12-03 —
    // шаг 190.4, красная ночь #42, решение владельца: GHSA-9hmx-4f52-v64x (распаковка в памяти без обратного давления),
    // GHSA-xm6h-2993-3ch9 (квадратичная память на глубине символических ссылок) — тот же класс «злонамеренный архив при распаковке»;
    // high от 2026-12-05 — шаг 192.4, решение владельца: GHSA-9239-v992-p74f (неограниченная память в обход maxDecompressionRatio);
    // два high от 2026-12-07 — шаг 194.3, красная ночь #48, решение владельца: GHSA-343g-5v7x-x325 и GHSA-5qxq-cgm8-6j7r
    // (квадратичный getDirs на длинном или глубоком linkpath при асинхронной распаковке — неперехватываемая нехватка памяти)
    advisories: [
      'GHSA-25mm-r35j-6hgm', 'GHSA-3wwj-8j6r-q339', 'GHSA-4pf9-5fpx-xmr6', 'GHSA-6wwr-g865-f46r', 'GHSA-72fp-85cc-g945',
      'GHSA-7c32-79xj-j3jp', 'GHSA-98v3-7xjr-fg83', 'GHSA-ffhw-4r4q-5cwv', 'GHSA-gvrf-jx37-rjv5', 'GHSA-hqgx-p3r3-2cfg',
      'GHSA-jmj2-9c5q-vw73', 'GHSA-mhqm-9wj8-w7r4', 'GHSA-mpg7-vg3p-wc3m', 'GHSA-p96f-8xj2-g85p', 'GHSA-ph3c-p786-j4rp',
      'GHSA-qv2w-fc3h-pm27', 'GHSA-rgjp-p5j7-w36x', 'GHSA-wpwg-r92p-fjjh',
      'GHSA-9hmx-4f52-v64x', 'GHSA-xm6h-2993-3ch9',
      'GHSA-9239-v992-p74f',
      'GHSA-343g-5v7x-x325', 'GHSA-5qxq-cgm8-6j7r',
    ],
  },
];
