#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleHook, hasPendingHold, idleState, recordIdle, configAt, ttlChoice, stateFile, readSessionState, receiptFile, isWorktreeHandoff, worktreeOf, userConfigPath, KEY_RE, PROVIDERS } from '../lib/runtime.mjs';
import { storeAt } from '../lib/location.mjs';
import { hash, readJson, readText, safePath } from '../lib/storage.mjs';

const HELP = `Cachetoast 0.1.4 — local handoffs, inspired in part by Antiburn
Usage: cachetoast <command> [--repo PATH] [options]
  init       Install in the current repo (or --repo) for the agents you have installed.
             [--provider claude,codex,pi,omp,agy] [--dry-run]
             [--claude-cache-ttl TTL] [--codex-cache-ttl TTL] [--pi-cache-ttl TTL] [--omp-cache-ttl TTL] [--agy-cache-ttl TTL]
             [--min-context-tokens 100000] [--target-tokens 250000]
             [--storage local|external] [--headless hold|advisory|off]
  update     Refresh an existing installation from this copy of Cachetoast; keeps installed providers.
             [--provider claude,codex,pi,omp,agy] [--dry-run] (same policy options as init)
  status     List tracked sessions, policy, and handoff keys
  handoff    --key KEY, or --provider P for its latest in this worktree: print the saved fresh-session prompt
  uninstall  Remove Cachetoast and preserve unrelated hook settings [--purge-state]
  hook       --provider claude|codex|agy: JSON lifecycle event on stdin (internal; Pi and OMP run in-process)
Cache TTLs are read from Claude Code sessions, 30m for Codex (GPT-5.6+), and guessed for Pi and OMP.
To override (5m, 30m, 1h, 12h, 24h), pass --<agent>-cache-ttl: saved per user in ~/.config/cachetoast/config.json,
or per repo in the gitignored .cachetoast/local.json. A TTL a Claude session reports always wins.
Claude Code, Pi, and OMP attempt idle native compaction at 4m / 25m / 55m for 5m / 30m / 1h TTLs.
Codex uses the handoff fallback; its hooks cannot portably compact an already-open session.
If compaction did not succeed, large sessions get a handoff once per idle period.
Launch OMP from the repo root. Use /cachetoast-handoff KEY in a fresh OMP session.
New installs set CLAUDE_CODE_AUTO_COMPACT_WINDOW to 400000 unless an existing limit or --target-tokens is lower.
This overrides /autocompact.
At handoff, qualifying Claude Code, Codex, and interactive OMP prompts in hold mode block after a confirmed Orca CLI escalation.
The coordinator should start a fresh session and run the provider's handoff command.
Without a confirmed signal via the Orca CLI environment, these prompts continue
uncached with a notice. Orca defines its own handled status.
Unattended runners (no person to resend a held prompt) set CACHETOAST_UNATTENDED=1, or CACHETOAST_HEADLESS=advisory|off,
or "headless": "advisory" in .cachetoast/config.json: the prompt then runs, with the handoff saved and a notice (advisory) or silently (off).
Claude Code hooks use advisory mode unless off for CLAUDE_CODE_SESSION_ATTENDED=0 or CLAUDE_CODE_ENTRYPOINT=sdk-cli, sdk-ts or sdk-py.
For codex exec (including resume), set CACHETOAST_UNATTENDED=1. Otherwise a cold prompt can be held.
Pi and OMP RPC and no-UI inputs use advisory mode unless off. Antigravity CLI defaults to advisory.
State and handoffs live in .cachetoast/ by default. "storage": "external" in .cachetoast/config.json (or CACHETOAST_STATE_DIR)
keeps them outside every worktree, in one directory per clone (under $CACHETOAST_STATE_DIR, $XDG_STATE_HOME/cachetoast, or ~/.local/state/cachetoast).
In external advisory mode each Stop saves a rolling handoff before idle parking. Use status, then handoff --key CHECKPOINT_KEY.
Uninstall leaves that shared directory alone unless --purge-state is passed.
Hooks and handoffs run locally. Native compaction uses the agent's model and normal billing.
`;
function options(args) {
  const result = {};
  const booleans = new Set(['dry-run', 'help', 'purge-state']);
  const allowed = new Set(['repo', 'provider', 'claude-cache-ttl', 'codex-cache-ttl', 'pi-cache-ttl', 'omp-cache-ttl', 'agy-cache-ttl', 'min-context-tokens', 'target-tokens', 'key', 'storage', 'headless', ...booleans]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('--') || !allowed.has(arg.slice(2))) throw new Error(`Unknown option: ${arg}`);
    const name = arg.slice(2);
    if (Object.hasOwn(result, name)) throw new Error(`Duplicate option: ${arg}`);
    if (booleans.has(name)) result[name] = true;
    else { const value = args[++i]; if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}`); result[name] = value; }
  }
  return result;
}
async function stdin() {
  let text = '';
  for await (const b of process.stdin) { text += b; if (Buffer.byteLength(text) > 1024 * 1024) throw new Error('stdin exceeds 1 MiB'); }
  return text;
}
function findRoot(start) {
  let root = path.resolve(start);
  while (!fs.existsSync(path.join(root, '.cachetoast/config.json'))) {
    const parent = path.dirname(root);
    if (parent === root) throw new Error('No Cachetoast config found; run init');
    root = parent;
  }
  return root;
}
const NAMES = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi', omp: 'OMP', agy: 'Antigravity CLI' };
const integer = value => value === undefined ? undefined : Number(value);
function validateKey(key) { if (!KEY_RE.test(key ?? '')) throw new Error('Use a session key from status'); return key; }
function handoffKeys(root) {
  const store = storeAt(root), dir = safePath(store.base, `${store.prefix}handoffs`);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.md') && KEY_RE.test(entry.name.slice(0, -3)))
    .map(entry => entry.name.slice(0, -3)).sort();
}
function latestRecordedHandoff(root, provider, keys) {
  const store = storeAt(root), dir = safePath(store.base, `${store.prefix}state`);
  if (!fs.existsSync(dir)) return;
  // A separately keyed receipt is named by its session, not by a matching state filename.
  const candidates = new Set(keys);
  let latest, newest = -1;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.startsWith(`${provider}-`) || !entry.name.endsWith('.json')) continue;
    const session = entry.name.slice(0, -5);
    if (!KEY_RE.test(session)) continue;
    let state;
    try { state = readSessionState(root, session); }
    catch (error) {
      if (error.code === 'EACCES' || error.code === 'EPERM') continue;
      throw error;
    }
    const at = state?.heldAt;
    if (!Number.isSafeInteger(at) || at < 0 || at < newest) continue;
    const matches = key => candidates.has(key) && (state.heldReceiptHash == null ||
      hash(readText(receiptFile(root, key))) === state.heldReceiptHash);
    let key = state.heldReceiptKey ?? session;
    if (!matches(key)) {
      // Ending a hold retires its key but keeps heldAt and the hash of the last receipt.
      if (state.heldReceiptKey != null || !state.heldReceiptHash || !Array.isArray(state.retiredReceipts)) continue;
      key = state.retiredReceipts.find(receipt => matches(receipt?.key))?.key;
      if (!key) continue;
    }
    if (at === newest && key <= latest) continue;
    latest = key;
    newest = at;
  }
  return latest;
}
function latestHandoff(root, provider) {
  if (!PROVIDERS.includes(provider)) throw new Error(`handoff needs --key KEY or --provider ${PROVIDERS.join('|')}`);
  // An external store pools every worktree of the clone: only this worktree's own handoffs are its latest.
  const here = worktreeOf(root);
  const keys = handoffKeys(root).filter(key => key.startsWith(`${provider}-`) && isWorktreeHandoff(root, key, here));
  if (!keys.length) throw new Error('No saved handoff yet');
  if (keys.length === 1) return keys[0];
  const recorded = latestRecordedHandoff(root, provider, keys);
  if (recorded) return recorded;
  // Legacy or copied receipts without usable state: keys are sorted, so ties are stable.
  let latest, newest = -Infinity;
  for (const key of keys) {
    const mtime = fs.statSync(receiptFile(root, key)).mtimeMs;
    if (mtime >= newest) { latest = key; newest = mtime; }
  }
  return latest;
}
async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--help' || argv[0] === '-h') { process.stdout.write(HELP); return; }
  const [command = 'help', ...args] = argv, o = options(args);
  if (command === 'help' || o.help) { process.stdout.write(HELP); return; }
  if (command === 'idle') {
    const input = JSON.parse(await stdin()), root = findRoot(o.repo ?? process.cwd());
    const out = input.status ? recordIdle(root, o.provider, input.session_id, input)
      : idleState(root, o.provider, input.session_id);
    process.stdout.write(JSON.stringify(out) + '\n');
    return;
  }
  if (command === 'hook') {
    // A cost advisory must never stop work because of its own failure: fail open with a visible warning.
    let result, writingHold = false;
    try {
      const input = JSON.parse(await stdin());
      if (o.provider === 'agy') {
        // agy's server is shared across workspaces, so the install is found from this file, never from the payload.
        const { agyHook } = await import('../lib/agy-hook.mjs');
        const own = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
        let out;
        try { out = fs.existsSync(path.join(own, '.cachetoast', 'config.json')) ? agyHook(own, input, { env: process.env }) : {}; }
        catch (error) {
          // agy rejects unknown keys, so a failure abstains and reports on stderr.
          console.error(`cachetoast: skipped this check: ${error.message}. Run its status command to reconcile.`);
          out = input?.hookEventName === 'Stop' ? { decision: '' } : {};
        }
        process.stdout.write(JSON.stringify(out) + '\n');
        return;
      }
      result = await handleHook(findRoot(o.repo ?? input.cwd ?? process.cwd()), o.provider, input, {
        env: process.env,
        presentHold: out => {
          writingHold = true;
          return new Promise((resolve, reject) => {
            process.stdout.write(JSON.stringify(out) + '\n', error => error ? reject(error) : resolve());
          });
        }
      });
    } catch (error) {
      if (writingHold) throw error; // A partial write may already be visible. Keep the receipt pending.
      const note = `Cachetoast skipped this check: ${error.message}. Run its status command to reconcile.`;
      if (o.provider === 'agy') console.error(`cachetoast: ${note}`); // agy accepts only its own output keys
      result = o.provider === 'agy' ? {} : { systemMessage: note };
    }
    if (!writingHold) process.stdout.write(JSON.stringify(result) + '\n');
    return;
  }
  // Installer code loads only for install commands, keeping hooks fast.
  if (command === 'init' || command === 'update') {
    const { install, update, detectProviders } = await import('../lib/install.mjs');
    const updating = command === 'update';
    const root = updating && !o.repo ? findRoot(process.cwd()) : path.resolve(o.repo ?? process.cwd());
    const unreadable = new Set();
    const providers = o.provider ? o.provider.split(',') : updating ? undefined : detectProviders(process.env, unreadable);
    const skipped = unreadable.size ? ` (permission denied checking ${[...unreadable].join(', ')})` : '';
    if (providers && !providers.length) throw new Error(`No Claude Code, Codex, Pi, OMP, or Antigravity CLI installation found${skipped}; pass --provider claude,codex,pi,omp,agy`);
    if (skipped) console.error(`cachetoast: warning: some agents may not be detected${skipped}; pass --provider to choose them.`);
    if (providers?.some(p => !PROVIDERS.includes(p))) throw new Error(`Choose providers from ${PROVIDERS.join(', ')}`);
    const cacheTtl = Object.fromEntries(PROVIDERS.map(p => [p, o[`${p}-cache-ttl`]]));
    const result = (updating ? update : install)(root, {
      providers, cacheTtl, minContextTokens: integer(o['min-context-tokens']), targetTokens: integer(o['target-tokens']), storage: o.storage, headless: o.headless, dryRun: o['dry-run']
    });
    const list = items => items.map(p => NAMES[p] ?? p).join(', ');
    const action = updating ? 'update' : 'install';
    console.log(result.changed.length
      ? `${result.dryRun ? `Dry run: would ${action} Cachetoast` : `Cachetoast ${updating ? 'updated' : 'installed'}`} in ${root} (${list(result.providers)}).`
      : `Cachetoast: up to date in ${root}.`);
    if (result.dryRun && result.changed.length) {
      const changed = [...new Set(result.changed.map(f => f.startsWith('.cachetoast/runtime/') ? '.cachetoast/runtime/' : f))];
      console.log(`Would change: ${changed.join(', ')}`);
    }
    if (result.userConfig) console.log(`${result.dryRun ? 'Would save' : 'Saved'} cache TTLs to ${result.userConfig}.`);
    if (result.dryRun || !result.changed.length) return;
    const next = ['Restart your agent.'];
    if (result.providers.includes('claude')) next.push('Claude: launch from the repo root, trust the project, and check /plugin for cachetoast-idle (requires mods support).');
    if (result.providers.includes('codex') || result.providers.includes('pi')) next.push('Trust the repo.');
    if (result.providers.includes('codex')) next.push('Codex: review /hooks. Proactive idle compaction is unavailable, so the handoff is the fallback.');
    if (result.providers.includes('omp')) next.push('OMP: launch from the repo root.');
    if (result.providers.includes('agy')) next.push('Antigravity CLI: launch from the repo root. Cachetoast advises on a cold prompt and saves a handoff; it ends the turn only if .cachetoast/config.json has "agy": {"hold": "terminate"}.');
    console.log(next.join(' '));
    return;
  }
  const root = findRoot(o.repo ?? process.cwd());
  if (command === 'uninstall') {
    const { uninstall } = await import('../lib/install.mjs');
    const result = uninstall(root, { purgeState: o['purge-state'] });
    console.log(`Cachetoast uninstalled from ${root}.`);
    if (result.kept.length) console.log(`Kept: ${result.kept.join(', ')}.`);
    for (const warning of result.warnings) console.error(`cachetoast: warning: ${warning}.`);
  } else if (command === 'handoff') {
    // Without --key, the most recently held session for --provider: what a fresh session's /cachetoast-handoff wants.
    const key = o.key ? validateKey(o.key) : latestHandoff(root, o.provider);
    const text = readText(receiptFile(root, key));
    if (!text) throw new Error('No saved handoff for this session yet');
    process.stdout.write(text);
  } else if (command === 'status') {
    const config = configAt(root), store = storeAt(root), dir = safePath(store.base, `${store.prefix}state`);
    const keys = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json') && KEY_RE.test(f.slice(0, -5))).map(f => f.slice(0, -5)) : [];
    const sessions = keys.map(key => {
      try {
        const s = readJson(stateFile(root, key));
        return { key, provider: s.provider, worktree: s.worktree ?? (store.external ? null : worktreeOf(root)), checkpointKey: s.checkpointKey,
          ...ttlChoice(config, s.provider, s), heldAt: s.heldAt ?? null, heldReceiptKey: s.heldReceiptKey, orcaSignalError: s.orcaSignalError, receiptCleanupError: s.receiptCleanupError, noticePending: hasPendingHold(root, key, s), contextTokens: s.contextTokens ?? null, lastActivity: s.lastActivity, compaction: s.compaction ?? null, warnings: s.warnings ?? [] };
      } catch (error) { return { key, error: `Unreadable state (${error.message}); delete it to reset` }; }
    });
    console.log(JSON.stringify({ config, storage: { mode: store.external ? 'external' : 'local', dir: store.dir }, userConfig: userConfigPath(), sessions, handoffs: handoffKeys(root), note: 'Cache availability is inferred. A pending notice means a saved handoff still needs local presentation.' }, null, 2));
  } else throw new Error(`Unknown command: ${command}`);
}
main().catch(error => { console.error(`cachetoast: ${error.message}`); process.exitCode = 1; });
