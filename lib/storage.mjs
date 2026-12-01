import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const hash = text => crypto.createHash('sha256').update(text).digest('hex');
export const keyFor = (provider, id) => `${provider}-${hash(String(id)).slice(0, 24)}`;
export function safePath(root, relative) {
  root = path.resolve(root);
  const target = path.resolve(root, relative);
  if (!target.startsWith(root + path.sep)) throw new Error('Path escapes repository');
  let cursor = root;
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error('Repository root must not be a symlink');
  for (const part of path.relative(root, target).split(path.sep)) {
    cursor = path.join(cursor, part);
    let stat;
    try { stat = fs.lstatSync(cursor); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (stat?.isSymbolicLink()) throw new Error(`Refusing symlink: ${cursor}`);
  }
  return target;
}
export function readText(file, fallback = '') {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}
export function readJson(file, fallback = null) {
  const text = readText(file);
  return text ? JSON.parse(text) : fallback;
}
const OWNER_MARKER = /^([1-9]\d{0,9})-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function ownerIsDead(pid) {
  try { process.kill(pid, 0); return false; }
  catch (error) {
    if (error.code === 'ESRCH') return true;
    if (error.code === 'EPERM') return false;
    throw error;
  }
}
export function withFileLock(root, relative, action) {
  const file = safePath(root, relative), lock = safePath(root, `${relative}.lock`);
  fs.mkdirSync(lock, { recursive: true, mode: 0o700 });
  const own = `${process.pid}-${crypto.randomUUID()}`, marker = path.join(lock, own);
  // Publish before scanning so a later contender sees this marker before reading session state.
  fs.writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
  try {
    for (const name of fs.readdirSync(lock)) {
      if (name === own) continue;
      const match = OWNER_MARKER.exec(name);
      if (!match) continue;
      const pid = Number(match[1]);
      if (pid > 0x7fffffff) continue;
      if (!ownerIsDead(pid)) throw new Error(`Session state is locked by process ${pid}. Retry after that process exits`);
      // This unique name belongs to the dead acquisition even if another process reaps it first.
      try { fs.unlinkSync(path.join(lock, name)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return action(file);
  }
  finally {
    // The mutation may already be committed. A cleanup error must not change its outcome.
    try { fs.unlinkSync(marker); } catch {}
  }
}
export const atomicWrite = (root, relative, value) => writeFileAtomic(safePath(root, relative), value);
export function writeFileAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (error) {
    // A cleanup failure must not replace the write error.
    try { fs.rmSync(tmp, { force: true }); } catch (e) { error.message += `; also could not remove ${tmp}: ${e.message}`; }
    throw error;
  }
}
