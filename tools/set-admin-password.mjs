import { randomBytes, scryptSync } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { emitKeypressEvents } from 'node:readline';
if (!process.stdin.isTTY) throw new Error('Run this command in an interactive terminal. Passwords are never accepted as command arguments.');
async function hidden(prompt) {
  process.stdout.write(prompt);
  emitKeypressEvents(process.stdin); process.stdin.setRawMode(true); process.stdin.resume();
  return new Promise((resolve, reject) => {
    let value = '';
    function keypress(character, key) {
      if (key?.ctrl && key.name === 'c') { cleanup(); reject(new Error('Canceled.')); }
      else if (key?.name === 'return') { cleanup(); resolve(value); }
      else if (key?.name === 'backspace') value = value.slice(0, -1);
      else if (character && !key?.ctrl && !key?.meta && !/[\r\n\u001b]/.test(character)) value += character;
    }
    function cleanup() { process.stdin.off('keypress', keypress); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); }
    process.stdin.on('keypress', keypress);
  });
}
const password = await hidden('New admin passphrase (16–128 characters, hidden): ');
if (password.length < 16 || password.length > 128) throw new Error('Use a passphrase of 16–128 characters.');
if (password !== await hidden('Confirm passphrase (hidden): ')) throw new Error('Passphrases do not match.');
const salt = randomBytes(16).toString('hex');
const hash = scryptSync(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }).toString('hex');
const dir = path.resolve(process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.data'));
await mkdir(dir, { recursive: true, mode: 0o700 });
await writeFile(path.join(dir, 'admin-password.json'), JSON.stringify({ salt, hash }), { mode: 0o600 });
console.log('Password saved as a salted scrypt hash. Restart the server to activate it and invalidate existing sessions.');
