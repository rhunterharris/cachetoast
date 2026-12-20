import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { hash, readJson, safePath } from './storage.mjs';

export const STORAGE_MODES = ['local', 'external'];
const LOCAL_PREFIX = '.cachetoast/';

// The realpath of the deepest existing ancestor plus the parts that do not exist yet,
// so a root that has not been created can still be named, even below a symlinked parent such as /tmp.
function canonical(target) {
  let cursor = path.resolve(target);
  const missing = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cursor), ...missing.reverse()); } catch (error) {
      const parent = path.dirname(cursor);
      if (error.code !== 'ENOENT' || parent === cursor) throw error;
      missing.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

const within = (child, parent) => {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

// Linked worktrees share one object store, so they share one external state directory.
const repoInfos = new Map();
function repoInfo(root) {
  const real = fs.realpathSync(root);
  let info = repoInfos.get(real);
  if (!info) {
    let common = null;
    try {
      const raw = execFileSync('git', ['-C', real, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
        encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
      if (raw) common = fs.realpathSync(raw);
    } catch {}
    info = { real, common, id: hash(common ?? real).slice(0, 24) };
    repoInfos.set(real, info);
  }
  return info;
}

// External state must stay outside this checkout, its .git directory, and every linked worktree of the clone.
function excludedRoots({ real, common }) {
  const roots = [real];
  if (!common) return roots;
  roots.push(common);
  if (path.basename(common) === '.git') roots.push(path.dirname(common));
  const worktreesDir = path.join(common, 'worktrees');
  try {
    for (const entry of fs.readdirSync(worktreesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        const gitdir = fs.readFileSync(path.join(worktreesDir, entry.name, 'gitdir'), 'utf8').trim();
        if (gitdir) roots.push(canonical(path.dirname(path.resolve(path.join(worktreesDir, entry.name), gitdir))));
      } catch {}
    }
  } catch {}
  return roots;
}

function rejectSymlink(target) {
  try {
    if (fs.lstatSync(target).isSymbolicLink()) throw new Error(`State directory must not be a symlink: ${target}`);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export const storageModeOf = config => {
  const mode = config?.storage ?? 'local';
  if (!STORAGE_MODES.includes(mode)) throw new Error(`storage must be ${STORAGE_MODES.join(' or ')}`);
  return mode;
};

// Where session state and handoffs live. Local keeps them in the repo's .cachetoast directory.
// External keeps them in one per-clone directory outside every worktree, so no worktree gains ignored files:
//   $CACHETOAST_STATE_DIR/<clone id>, else $XDG_STATE_HOME/cachetoast/<clone id>, else ~/.local/state/cachetoast/<clone id>.
// `base` and `prefix` form a path for safePath: state lives at <base>/<prefix>state/ and <base>/<prefix>handoffs/.
// Reading never creates the directory; `create` makes it private (0700) and resolves symlinked parents.
export function storeAt(root, { create = false, env = process.env } = {}) {
  root = path.resolve(root);
  const override = env.CACHETOAST_STATE_DIR;
  if (!override && storageModeOf(readJson(safePath(root, '.cachetoast/config.json'))) === 'local') {
    return { external: false, base: root, prefix: LOCAL_PREFIX, dir: path.join(root, '.cachetoast') };
  }
  if (override && !path.isAbsolute(override)) {
    throw new Error(`CACHETOAST_STATE_DIR must be an absolute path: ${override}`);
  }
  const xdg = env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(env.HOME || os.homedir(), '.local', 'state');
  const parent = path.resolve(override || path.join(xdg, 'cachetoast'));
  if (override) rejectSymlink(parent);
  const info = repoInfo(root);
  const dir = path.join(parent, info.id);
  rejectSymlink(dir);
  const resolved = canonical(dir);
  for (const excluded of excludedRoots(info)) {
    if (within(resolved, excluded) || within(excluded, resolved)) {
      throw new Error(`External state directory must be outside the repository: ${resolved}`);
    }
  }
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const base = canonical(dir);
  return { external: true, base, prefix: '', dir: base };
}
