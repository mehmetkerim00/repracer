/**
 * Живой тест очереди уведомлений Amazon (шаг 192.3): подписанные вызовы SQS ключом пользователя IAM уведомлений.
 *
 * Ни одного идентификатора в коде: ключ, адреса очередей, ARN, регион и номер аккаунта читаются из файла секретов
 * `$HOME/.config/repracer/secrets/amazon-notifications.env` (или `REPRACER_NOTIFICATIONS_ENV_FILE`) ПОСТРОЧНО, как текст `KEY=value`:
 * файл не исполняется. Модуль ничего не печатает сам; строки, которые он возвращает, очищены от идентификатора ключа и 12-значных чисел.
 * Подпись — SigV4 кода приёмника (`packages/amazon-notifications`), тот же код, что в работе.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { signRequest } from '../../../packages/amazon-notifications/src/sigv4.ts';

export const ENV_PATH = process.env.REPRACER_NOTIFICATIONS_ENV_FILE ?? join(homedir(), '.config/repracer/secrets/amazon-notifications.env');

/** Строки `KEY=value` файла — как текст; кавычки вокруг значения снимаются, остальное не трогается */
export function envValues(path: string = ENV_PATH): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, '$2').trim();
  }
  return out;
}

export function required(env: Record<string, string>, key: string): string {
  const v = env[key];
  if (!v) throw new Error(`${key} is missing in the secrets file`);
  return v;
}

/** Адрес очереди по её ARN (`arn:aws:sqs:<регион>:<аккаунт>:<имя>`) — в коде нет ни имени очереди, ни аккаунта */
export function queueUrlOfArn(arn: string): string {
  const m = /^arn:aws:sqs:([a-z0-9-]+):(\d{12}):([A-Za-z0-9_-]{1,80})$/.exec(arn);
  if (!m) throw new Error('the queue ARN in the secrets file has an unexpected form');
  return `https://sqs.${m[1]}.amazonaws.com/${m[2]}/${m[3]}`;
}

export type SqsResult = { ok: true; status: number; data: Record<string, unknown> } | { ok: false; status: number; type: string; message: string };

export interface Sqs {
  /** Один вызов SQS по протоколу AWS JSON; ошибки HTTP не бросаются, а возвращаются */
  call(op: string, params: Record<string, unknown>): Promise<SqsResult>;
  scrub(s: unknown): string;
}

export function sqsClient(env: Record<string, string> = envValues(), credentials?: { accessKeyId: string; secretAccessKey: string }): Sqs {
  const region = required(env, 'REPRACER_AWS_REGION');
  const creds = credentials ?? { accessKeyId: required(env, 'REPRACER_AWS_ACCESS_KEY_ID'), secretAccessKey: required(env, 'REPRACER_AWS_SECRET_ACCESS_KEY') };
  const scrub = (s: unknown) => String(s ?? '').split(creds.accessKeyId).join('<key id>').replace(/\b\d{12}\b/g, '<account>');
  const url = `https://sqs.${region}.amazonaws.com/`;
  return {
    scrub,
    async call(op, params) {
      const headers = { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': `AmazonSQS.${op}` };
      const body = JSON.stringify(params);
      const signed = signRequest({ method: 'POST', url, headers, body }, creds, region, 'sqs', new Date());
      let res: Response;
      try { res = await fetch(url, { method: 'POST', headers: signed, body, signal: AbortSignal.timeout(20_000) }); } catch (e) {
        return { ok: false, status: 0, type: 'NO_ANSWER', message: scrub((e as Error).message) };
      }
      const text = await res.text();
      let data: Record<string, unknown> | null = null;
      try { data = JSON.parse(text) as Record<string, unknown>; } catch { data = null; }
      if (res.ok) return { ok: true, status: res.status, data: data ?? {} };
      const type = String(data?.__type ?? `HTTP ${res.status}`).split('#').pop()!.split(';')[0]!;
      return { ok: false, status: res.status, type, message: scrub(data?.message ?? data?.Message ?? '') };
    },
  };
}
