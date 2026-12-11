// Kryptering av datafilen. Samma format läses av hemsidan (docs/app.js) med WebCrypto.
// PBKDF2-SHA256 -> AES-256-GCM. Taggen ligger sist i chiffertexten, precis som WebCrypto vill ha den.
import { randomBytes, pbkdf2Sync, createCipheriv, createDecipheriv } from 'node:crypto';

export const ITERATIONS = 600_000;

function deriveKey(password, salt, iterations) {
  return pbkdf2Sync(password, salt, iterations, 32, 'sha256');
}

export function encrypt(obj, password) {
  if (!password) throw new Error('Lösenord saknas (SITE_PASSWORD).');
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveKey(password, salt, ITERATIONS);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plain = Buffer.from(JSON.stringify(obj), 'utf8');
  const ct = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  return {
    v: 1,
    kdf: 'PBKDF2-SHA256',
    iter: ITERATIONS,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    data: ct.toString('base64'),
  };
}

export function decrypt(file, password) {
  const salt = Buffer.from(file.salt, 'base64');
  const iv = Buffer.from(file.iv, 'base64');
  const all = Buffer.from(file.data, 'base64');
  const tag = all.subarray(all.length - 16);
  const ct = all.subarray(0, all.length - 16);
  const key = deriveKey(password, salt, file.iter);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}
