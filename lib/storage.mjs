import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const hash = text => crypto.createHash('sha256').update(text).digest('hex');
export const keyFor = (provider, id) => `${provider}-${hash(String(id)).slice(0, 24)}`;
export function safePath(root, relative) {
  root = path.resolve(root);
  const target = path.resolve(root, relative);
  if (!target.startsWith(root + path.sep)) throw new Error('Path escapes repository');
  let cursor = root;
  try {
    if (fs.lstatSync(root).isSymbolicLink()) throw new Error('Repository root must not be a symlink');
  } catch (e) {
    // An external state directory is created on first write; until then nothing below it can be a symlink.
    if (e.code === 'ENOENT') return target;
    throw e;
  }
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
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const OWNER_MARKER = new RegExp(`^([1-9][0-9]{0,9})-${UUID}$`);
const WRITE_TEMP_SUFFIX = new RegExp(`^${UUID}[.]tmp$`);
const LOCK_WAIT_MS = 2000;
const lockWait = new Int32Array(new SharedArrayBuffer(4));
export class SessionLockTimeout extends Error {
  constructor() { super('Cachetoast is still updating this session. Send your prompt again to retry.'); }
}
function ownerIsDead(pid) {
  try { process.kill(pid, 0); return false; }
  catch (error) {
    if (error.code === 'ESRCH') return true;
    if (error.code === 'EPERM') return false;
    throw error;
  }
}
// Each acquisition keeps this marker's inode open. A recycled PID can't inherit the
// old process's descriptor. A null result means the probe could not establish ownership.
function ownsMarker(pid, slot, marker) {
  if (process.platform === 'linux') {
    const dir = `/proc/${pid}/fd`;
    try {
      const opened = fs.statSync(`${dir}/${slot}`, { bigint: true });
      return opened.ino === marker.ino && opened.dev === marker.dev;
    } catch (error) {
      if (error.code === 'ENOENT') {
        try { if (!fs.readdirSync(dir).includes(String(slot))) return false; } catch {}
      }
      return null;
    }
  }
  if (process.platform === 'darwin') {
    // Skip blocking mount lookups (-b). They can exhaust the probe timeout before
    // lsof reports the descriptor's device and inode, even for a local marker.
    // A cwd record establishes that lsof could inspect this process even if the slot is absent.
    const result = spawnSync('/usr/sbin/lsof', ['-nP', '-b', '-a', '-p', String(pid), '-d', `cwd,${slot}`, '-FfDit'], {
      encoding: 'utf8', timeout: 500, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore']
    });
    if (result.status !== 0) return null;
    const files = result.stdout.split('\nf');
    if (!files.some(file => /^cwd\n/m.test(file))) return null;
    const opened = files.find(file => file.startsWith(`${slot}\n`));
    if (!opened) return false;
    const type = /^t(.+)$/m.exec(opened)?.[1];
    if (type && type !== 'REG') return false;
    const dev = /^D(0x[\da-f]+)$/mi.exec(opened)?.[1], ino = /^i(\d+)$/m.exec(opened)?.[1];
    if ((dev && BigInt(dev) !== marker.dev) || (ino && BigInt(ino) !== marker.ino)) return false;
    return dev && ino ? true : null;
  }
  return null;
}
function markerOwner(file, pid) {
  if (ownerIsDead(pid)) return false;
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    if (error.code === 'EACCES' || error.code === 'EPERM') return null;
    throw error;
  }
  let marker, slot;
  try {
    marker = fs.fstatSync(fd, { bigint: true });
    if (!marker.isFile() || marker.size > 32n) return null;
    slot = /^fd:(\d+)\n$/.exec(readText(fd))?.[1];
  } finally { fs.closeSync(fd); }
  // Legacy markers lack an acquisition identity. File wall-clock times can't prove PID reuse.
  return slot === undefined ? null : ownsMarker(pid, Number(slot), marker);
}
function lockContention(lock, deadline, own) {
  let contention = null;
  for (const name of fs.readdirSync(lock)) {
    if (name === own) continue;
    const unpublished = name.endsWith('.tmp');
    const pid = Number(OWNER_MARKER.exec(unpublished ? name.slice(0, -4) : name)?.[1]);
    if (!Number.isInteger(pid) || pid > 0x7fffffff) continue;
    const marker = path.join(lock, name);
    if (unpublished) {
      // A live contender may still be writing its descriptor before publishing the marker.
      try {
        if (ownerIsDead(pid) && fs.lstatSync(marker).isFile()) fs.unlinkSync(marker);
      } catch {}
      continue;
    }
    const owner = markerOwner(marker, pid);
    if (owner === true) return 'active';
    if (owner === null) {
      contention = 'unverifiable';
      // Each process probe has its own timeout. Avoid stacking them past the wait budget.
      if (performance.now() >= deadline) return contention;
      continue;
    }
    // The unique pathname belongs only to this acquisition, even with concurrent reapers.
    try { fs.unlinkSync(marker); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return contention;
}
function removeOrphanedWriteTemps(file) {
  const dir = path.dirname(file), prefix = path.basename(file) + '.';
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const { name } = entry;
    if (entry.isFile() && name.startsWith(prefix) && WRITE_TEMP_SUFFIX.test(name.slice(prefix.length))) {
      try { fs.unlinkSync(path.join(dir, name)); } catch {}
    }
  }
}
export function withFileLock(root, relative, action) {
  const file = safePath(root, relative), lock = safePath(root, `${relative}.lock`);
  fs.mkdirSync(lock, { recursive: true, mode: 0o700 });
  const deadline = performance.now() + LOCK_WAIT_MS;
  for (;;) {
    let contention = lockContention(lock, deadline);
    if (!contention) {
      const own = `${process.pid}-${crypto.randomUUID()}`, marker = path.join(lock, own), temp = `${marker}.tmp`;
      const fd = fs.openSync(temp, 'wx', 0o600);
      let published = false;
      const release = () => {
        // A mutation may already be committed. Cleanup errors must not change its outcome.
        try { fs.unlinkSync(published ? marker : temp); } catch {}
        try { fs.closeSync(fd); } catch {}
      };
      try {
        fs.writeFileSync(fd, `fd:${fd}\n`);
        fs.renameSync(temp, marker);
        published = true;
        // Publish before the decisive scan. If two attempts collide, both may yield, but
        // a later attempt always sees an earlier holder's marker before touching state.
        contention = lockContention(lock, deadline, own);
        if (!contention) {
          // State writers use this lock, so any matching temp from this session was abandoned.
          removeOrphanedWriteTemps(file);
          const result = action(file);
          if (result instanceof Promise) return result.finally(release);
          release();
          return result;
        }
      } catch (error) { release(); throw error; }
      release();
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      if (contention === 'active') throw new SessionLockTimeout();
      throw new Error('Could not verify the session lock owner after waiting. Kept the lock and skipped writing session state');
    }
    Atomics.wait(lockWait, 0, 0, Math.min(remaining, crypto.randomInt(20, 50)));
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
