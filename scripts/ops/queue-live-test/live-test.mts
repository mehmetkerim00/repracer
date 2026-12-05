/**
 * Живой тест очереди уведомлений Amazon с сообщениями Мердана из консоли (одобрение владельца 2026-11-30, шаг 192.3 — в репозитории).
 * Только права пользователя IAM уведомлений: чтение счётчиков, получение без удаления, смена видимости. Отправки нет — у ключа нет
 * `sqs:SendMessage`. Тело сообщения не печатается никогда: идентификаторы укорочены, тела — длиной.
 *
 *   node --experimental-strip-types scripts/ops/queue-live-test/live-test.mts counts
 *       — счётчики основной очереди и DLQ один раз (без получения) и выход
 *   … live-test.mts watch [часы]
 *       — счётчик основной очереди раз в минуту; больше нуля — ждёт ещё 3 минуты второе сообщение и выходит (печатает только счётчики)
 *   … live-test.mts run
 *       — при 2+ сообщениях: самое раннее проходит 5 получений без удаления и должно уйти в DLQ (проверка redrive); остальные
 *         возвращаются в очередь для настоящего приёмника (run-receiver.mts, отдельно). При одном — без учения, оно остаётся приёмнику.
 */
import { envValues, queueUrlOfArn, required, sqsClient } from './aws.mts';

const env = envValues();
const sqs = sqsClient(env);
const MAIN = required(env, 'REPRACER_SQS_QUEUE_URL');
const DLQ = queueUrlOfArn(required(env, 'REPRACER_SQS_DLQ_ARN'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Message { MessageId: string; ReceiptHandle: string; Body: string; Attributes?: Record<string, string> }

async function must(op: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await sqs.call(op, params);
  if (!r.ok) throw new Error(`sqs ${op}: ${r.type} ${r.message}`);
  return r.data;
}
async function counts(url: string): Promise<{ visible: number; inFlight: number }> {
  const a = ((await must('GetQueueAttributes', { QueueUrl: url, AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'] })).Attributes ?? {}) as Record<string, string>;
  return { visible: Number(a.ApproximateNumberOfMessages ?? 0), inFlight: Number(a.ApproximateNumberOfMessagesNotVisible ?? 0) };
}
async function receive(params: Record<string, unknown>): Promise<Message[]> {
  return ((await must('ReceiveMessage', { QueueUrl: MAIN, ...params })).Messages ?? []) as Message[];
}
const release = (m: Message) => must('ChangeMessageVisibility', { QueueUrl: MAIN, ReceiptHandle: m.ReceiptHandle, VisibilityTimeout: 0 });
const short = (id: string) => `${id.slice(0, 8)}…`;
const at = () => new Date().toISOString();
const mode = process.argv[2];

if (mode === 'counts') {
  const main = await counts(MAIN); const dlq = await counts(DLQ);
  console.log(`${at()} main queue: ${main.visible} visible, ${main.inFlight} in flight; DLQ: ${dlq.visible} visible, ${dlq.inFlight} in flight`);
  process.exit(0);
}

if (mode === 'watch') {
  const hours = Number(process.argv[3] ?? 12);
  const until = Date.now() + hours * 3_600_000;
  let down: number | null = null; let failures = 0; let reads = 0;
  while (Date.now() < until) {
    let c: { visible: number; inFlight: number };
    try { c = await counts(MAIN); } catch (e) {
      failures += 1;
      if (down === null) { down = Date.now(); console.log(`${at()} AWS unreachable (${(e as Error).message}); retrying every minute, silent until it is back`); }
      await sleep(60_000); continue;
    }
    reads += 1;
    if (down !== null) { console.log(`${at()} AWS reachable again after ${Math.round((Date.now() - down) / 60_000)} min`); down = null; }
    if (c.visible + c.inFlight > 0) {
      console.log(`${at()} message(s) in the main queue: ${c.visible} visible, ${c.inFlight} in flight; waiting 3 min for a second one`);
      await sleep(180_000);
      try {
        const after = await counts(MAIN); const dlq = await counts(DLQ);
        console.log(`${at()} main queue: ${after.visible} visible, ${after.inFlight} in flight; DLQ: ${dlq.visible}`);
      } catch (e) { console.log(`${at()} message seen, but the second read failed (${(e as Error).message})`); }
      process.exit(0);
    }
    await sleep(60_000);
  }
  console.log(`no message after ${hours} h (successful reads ${reads}, failed ${failures})`);
  process.exit(2);
}

if (mode === 'run') {
  const before = await counts(MAIN); const dlqBefore = await counts(DLQ);
  console.log(`before: main ${before.visible} visible / ${before.inFlight} in flight, DLQ ${dlqBefore.visible}`);
  // Каждое видимое сообщение берётся и прячется на 10 минут: во время учения видно только сообщение учения
  const held = new Map<string, Message>();
  for (let i = 0; i < 6 && held.size < before.visible; i++) {
    for (const m of await receive({ MaxNumberOfMessages: 10, WaitTimeSeconds: 2, VisibilityTimeout: 600, MessageSystemAttributeNames: ['ApproximateReceiveCount', 'SentTimestamp'] })) held.set(m.MessageId, m);
  }
  console.log(`taken: ${held.size} message(s), body lengths ${[...held.values()].map((m) => m.Body.length).join(', ')}`);
  const list = [...held.values()].sort((a, b) => Number(a.Attributes?.SentTimestamp ?? 0) - Number(b.Attributes?.SentTimestamp ?? 0));
  if (list.length >= 2) {
    const drill = list[0]!;
    console.log(`DLQ drill on ${short(drill.MessageId)} (the earliest); the other ${list.length - 1} stay hidden`);
    await release(drill);
    let last = Number(drill.Attributes?.ApproximateReceiveCount ?? 1); let empty = 0;
    for (let i = 0; i < 20 && empty < 3; i++) {
      const got = await receive({ MaxNumberOfMessages: 1, WaitTimeSeconds: 2, VisibilityTimeout: 30, MessageSystemAttributeNames: ['ApproximateReceiveCount'] });
      const m = got[0];
      if (!m) { empty += 1; continue; }
      if (m.MessageId !== drill.MessageId) { console.log(`unexpected message ${short(m.MessageId)} — released`); await release(m); continue; }
      last = Number(m.Attributes?.ApproximateReceiveCount ?? 0);
      console.log(`  receive #${last} of ${short(m.MessageId)} — not deleted, released`);
      await release(m);
    }
    console.log(`drill message last seen at receive count ${last}; after that the main queue stopped returning it`);
    let dlqNow = dlqBefore.visible;
    for (let i = 0; i < 18 && dlqNow <= dlqBefore.visible; i++) { await sleep(10_000); dlqNow = (await counts(DLQ)).visible; }
    console.log(`DLQ: ${dlqBefore.visible} → ${dlqNow} (${dlqNow > dlqBefore.visible ? 'the message moved to the dead-letter queue' : 'NOT moved'})`);
    for (const m of list.slice(1)) await release(m);
    console.log(`released ${list.length - 1} message(s) for the receiver`);
  } else {
    for (const m of list) await release(m);
    console.log('one message only: no DLQ drill; released for the receiver');
  }
  const after = await counts(MAIN);
  console.log(`now: main ${after.visible} visible / ${after.inFlight} in flight`);
  process.exit(0);
}

console.log('usage: live-test.mts counts | watch [hours] | run');
process.exit(2);
