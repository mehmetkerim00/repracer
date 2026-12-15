import { constants, createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes, type KeyObject } from 'node:crypto';

/**
 * Р-177 (шаг 43), шаг 221 [ADR-0078]: refresh-токен канала хранится ТОЛЬКО зашифрованным — конвертом открытого ключа, той же
 * конструкцией, что JWE `RSA-OAEP-256` + `A256GCM` (RFC 7516, RFC 7518 §4.3, §5.3), только примитивами `node:crypto`:
 * случайный ключ данных (32 байта) шифрует токен AES-256-GCM (вектор 12 байт, метка 16 байт), а сам ключ данных шифруется открытым
 * ключом RSA-3072 (OAEP, SHA-256). Консоль держит ТОЛЬКО открытые ключи и может токен зашифровать, но не расшифровать; закрытые ключи —
 * у процессов, работающих с каналом. Ключи — в файлах секретов, в базе и в репозитории их нет.
 *
 * Связанные данные (AAD) — тенант, аккаунт и имя ключа: шифротекст одного аккаунта, переложенный в строку другого, не открывается,
 * подменённое имя ключа ломает метку. Иначе строка с правом записи в таблицу могла бы «переселить» чужой токен себе.
 *
 * Хранение — прежние столбцы: `ciphertext` = зашифрованный ключ данных (длина модуля ключа) ‖ шифротекст токена.
 */

export interface Keyring {
  /** Ключ, которым шифруются НОВЫЕ токены; старые открываются своим `key_id` — так ключ меняется без перешифровки всех сразу */
  current: string;
  /** Открытые ключи — шифрование (есть у всех) */
  publicKeys: ReadonlyMap<string, KeyObject>;
  /** Закрытые ключи — расшифровка (только у процессов, работающих с каналом; у консоли пусто) */
  privateKeys: ReadonlyMap<string, KeyObject>;
}

export interface SealedToken {
  keyId: string;
  iv: Buffer;
  authTag: Buffer;
  ciphertext: Buffer;
}

const KEY_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MIN_MODULUS_BITS = 3072;

/** Только RSA не короче 3072 бит — иначе отказ; ключ в сообщение об ошибке не попадает */
function checkedKey(key: KeyObject): KeyObject {
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
  if (key.asymmetricKeyType !== 'rsa' || bits < MIN_MODULUS_BITS) throw new Error('CREDENTIALS_KEYRING_KEY_TYPE');
  return key;
}

/**
 * Файл ключей: `{"current":"k1","keys":{"k1":"<PEM>"}}`. Кольцо процессов канала — закрытые ключи (`PRIVATE KEY`, PKCS#8), открытые
 * выводятся из них; файл консоли — только открытые (`PUBLIC KEY`, SPKI). Смешивать нельзя. Ошибка разбора называет ЧТО не так, но не
 * содержимое файла: ключ в сообщение об ошибке не попадает никогда.
 */
export function loadKeyring(text: string): Keyring {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('CREDENTIALS_KEYRING_UNREADABLE');
  }
  const obj = parsed as { current?: unknown; keys?: unknown };
  if (typeof obj.current !== 'string' || !obj.keys || typeof obj.keys !== 'object') throw new Error('CREDENTIALS_KEYRING_SHAPE');
  const publicKeys = new Map<string, KeyObject>();
  const privateKeys = new Map<string, KeyObject>();
  for (const [id, value] of Object.entries(obj.keys as Record<string, unknown>)) {
    if (!KEY_ID.test(id) || typeof value !== 'string') throw new Error('CREDENTIALS_KEYRING_SHAPE');
    if (value.includes('PRIVATE KEY')) {
      let key: KeyObject;
      try { key = createPrivateKey(value); } catch { throw new Error('CREDENTIALS_KEYRING_KEY_TYPE'); }
      privateKeys.set(id, checkedKey(key));
      publicKeys.set(id, createPublicKey(key));
    } else if (value.includes('PUBLIC KEY')) {
      let key: KeyObject;
      try { key = createPublicKey(value); } catch { throw new Error('CREDENTIALS_KEYRING_KEY_TYPE'); }
      publicKeys.set(id, checkedKey(key));
    } else {
      // Прежнее симметричное кольцо (32 байта base64, ADR-0040) не принимается: его держали все, включая консоль
      throw new Error('CREDENTIALS_KEYRING_KEY_TYPE');
    }
  }
  if (privateKeys.size > 0 && privateKeys.size !== publicKeys.size) throw new Error('CREDENTIALS_KEYRING_MIXED');
  if (!publicKeys.has(obj.current)) throw new Error('CREDENTIALS_KEYRING_NO_CURRENT');
  return { current: obj.current, publicKeys, privateKeys };
}

/** Открытая часть кольца — то, что получает консоль */
export function publicPart(keyring: Keyring): Keyring {
  return { current: keyring.current, publicKeys: keyring.publicKeys, privateKeys: new Map() };
}

const pairs = new Map<string, { privateKey: KeyObject; publicKey: KeyObject }>();
/** Пара RSA-3072 для прогонов и тестов: живёт в памяти процесса, нигде не сохраняется; генерация — раз на имя */
function pairOf(id: string) {
  let pair = pairs.get(id);
  if (!pair) { pair = generateKeyPairSync('rsa', { modulusLength: MIN_MODULUS_BITS }); pairs.set(id, pair); }
  return pair;
}

/** Кольцо для прогонов и тестов (закрытый и открытый ключ одной пары) */
export function ephemeralKeyring(id = 'test'): Keyring {
  const { privateKey, publicKey } = pairOf(id);
  return { current: id, publicKeys: new Map([[id, publicKey]]), privateKeys: new Map([[id, privateKey]]) };
}

/** Тексты файлов кольца для прогонов и тестов: закрытое (процессы канала) и открытое (консоль) */
export function ephemeralKeyringFiles(id = 'test'): { privateText: string; publicText: string } {
  const { privateKey, publicKey } = pairOf(id);
  return {
    privateText: JSON.stringify({ current: id, keys: { [id]: privateKey.export({ type: 'pkcs8', format: 'pem' }) } }),
    publicText: JSON.stringify({ current: id, keys: { [id]: publicKey.export({ type: 'spki', format: 'pem' }) } }),
  };
}

const aad = (tenantId: string, channelAccountId: string, keyId: string) =>
  Buffer.from(`repracer/channel-credential/v2/${tenantId}/${channelAccountId}/${keyId}`, 'utf8');
const OAEP = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' } as const;

export function sealToken(keyring: Keyring, token: string, owner: { tenantId: string; channelAccountId: string }): SealedToken {
  const publicKey = keyring.publicKeys.get(keyring.current)!;
  const dataKey = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', dataKey, iv, { authTagLength: 16 });
  cipher.setAAD(aad(owner.tenantId, owner.channelAccountId, keyring.current));
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const wrapped = publicEncrypt({ key: publicKey, ...OAEP }, dataKey);
  dataKey.fill(0);
  return { keyId: keyring.current, iv, authTag: cipher.getAuthTag(), ciphertext: Buffer.concat([wrapped, encrypted]) };
}

export function openToken(keyring: Keyring, sealed: SealedToken, owner: { tenantId: string; channelAccountId: string }): string {
  // Шаг 221: открыть токен может только держатель закрытого ключа — у консоли его нет по построению
  if (keyring.privateKeys.size === 0) throw new Error('CREDENTIALS_NO_PRIVATE_KEY');
  const privateKey = keyring.privateKeys.get(sealed.keyId);
  if (!privateKey) throw new Error('CREDENTIALS_KEY_UNKNOWN');
  try {
    const size = (privateKey.asymmetricKeyDetails!.modulusLength!) / 8;
    if (sealed.ciphertext.length <= size || sealed.authTag.length !== 16) throw new Error('shape');
    const dataKey = privateDecrypt({ key: privateKey, ...OAEP }, sealed.ciphertext.subarray(0, size));
    const decipher = createDecipheriv('aes-256-gcm', dataKey, sealed.iv, { authTagLength: 16 });
    decipher.setAAD(aad(owner.tenantId, owner.channelAccountId, sealed.keyId));
    decipher.setAuthTag(sealed.authTag);
    const token = Buffer.concat([decipher.update(sealed.ciphertext.subarray(size)), decipher.final()]).toString('utf8');
    dataKey.fill(0);
    return token;
  } catch {
    // Ни шифротекст, ни ключ в ошибку не попадают: сообщение говорит только, ЧТО случилось
    throw new Error('CREDENTIALS_TAMPERED_OR_WRONG_ACCOUNT');
  }
}

export function newState(): { state: string; stateSha256: Buffer } {
  const state = randomBytes(32).toString('base64url');
  return { state, stateSha256: stateDigest(state) };
}

export const stateDigest = (state: string): Buffer => createHash('sha256').update(state, 'utf8').digest();
