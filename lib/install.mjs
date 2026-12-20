import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { policy, DEFAULT_MIN_CONTEXT } from './policy.mjs';
import { safePath, readText, readJson, atomicWrite, writeFileAtomic, hash } from './storage.mjs';
import { PROVIDERS, HEADLESS_MODES, userConfigPath, readUserConfig, ttlFor } from './runtime.mjs';
import { STORAGE_MODES, storeAt } from './location.mjs';

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
// Agents this user has: a CLI on PATH or a home directory (~/.claude, ~/.codex, ~/.pi, ~/.omp, ~/.agy).
// Directories that could not be searched are added to `unreadable` so the caller can say so.
export function detectProviders(env = process.env, unreadable = new Set()) {
  const home = env.HOME || os.homedir(), dirs = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const denied = e => e.code === 'EACCES' || e.code === 'EPERM';
  const onPath = name => dirs.some(dir => {
    const file = path.join(dir, name);
    try { fs.accessSync(file, fs.constants.X_OK); return true; } catch (e) {
      // Denied on an existing file only means it is not executable; on a missing one, the directory is unreadable.
      if (denied(e)) try { fs.statSync(file); } catch (s) { if (denied(s)) unreadable.add(dir); }
      return false;
    }
  });
  const inHome = name => { try { fs.statSync(path.join(home, `.${name}`)); return true; } catch (e) { if (denied(e)) unreadable.add(home); return false; } };
  return PROVIDERS.filter(p => onPath(p) || inHome(p));
}
function repoRoot(root) {
  root = path.resolve(root);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('Repository directory does not exist');
  return root;
}
const CODEX_CONFIG = '.codex/config.toml';
const GITIGNORE = '.gitignore';
const CODEX_LIMIT = 'model_auto_compact_token_limit';
const CODEX_SCOPE = 'model_auto_compact_token_limit_scope';
const IGNORES = ['state/', 'handoffs/', 'manifest.json', 'local.json'].map(p => `.cachetoast/${p}`);

// Find root assignments without treating text in a multiline string or array as a TOML key.
function codexRootKeys(lines) {
  const source = lines.join('\n');
  const tokens = /"""(?:\\[\s\S]|[^"\\]|"(?!"")|""(?!"))*"""{1,3}|'''[\s\S]*?''''{0,2}|"(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|#[^\r\n]*|[\[\]{}]/g;
  const starts = [];
  let position = 0;
  for (const line of lines) {
    starts.push(position);
    position += line.length + 1;
  }
  const keys = new Map();
  let token = tokens.exec(source), depth = 0;
  for (const [index, line] of lines.entries()) {
    const start = starts[index];
    while (token && token.index + token[0].length <= start) {
      if (token[0] === '[' || token[0] === '{') depth++;
      if (token[0] === ']' || token[0] === '}') depth--;
      token = tokens.exec(source);
    }
    if (depth || (token && token.index < start)) continue;
    if (/^\s*\[/.test(line)) break;
    const key = /^\s*(model_auto_compact_token_limit(?:_scope)?)\s*=/.exec(line)?.[1];
    if (key) keys.set(index, key);
  }
  return keys;
}

function ownedTextLines(relative, lines) {
  const owned = new Map();
  const rootKeys = relative === CODEX_CONFIG && codexRootKeys(lines);
  for (const [index, line] of lines.entries()) {
    const content = line.replace(/\r?\n$|\r$/, '');
    const key = rootKeys ? rootKeys.get(index) : IGNORES.includes(content) && content;
    if (!key) continue;
    if (!owned.has(key)) owned.set(key, []);
    owned.get(key).push({ index, content });
  }
  return owned;
}

const textLines = text => (text ?? '').match(/[^\n]*\n|[^\n]+$/g) ?? [];
const ownedText = (relative, text) => Object.fromEntries(
  [...ownedTextLines(relative, textLines(text))].map(([key, lines]) => [key, lines.map(line => line.content)])
);

function codexConfig(text, target) {
  const lines = text.split('\n');
  const owned = ownedTextLines(CODEX_CONFIG, lines);
  const limit = owned.get(CODEX_LIMIT) ?? [];
  const scope = owned.get(CODEX_SCOPE) ?? [];
  if (limit.length > 1) throw new Error('Duplicate Codex compaction key');
  if (scope.length > 1) throw new Error('Duplicate Codex compaction scope');
  if (limit.length) {
    const { index, content } = limit[0];
    const m = content.match(/^\s*model_auto_compact_token_limit\s*=\s*([\d_]+)\s*(?:#.*)?$/);
    if (!m) throw new Error('Unsupported Codex compaction scalar; use a plain integer');
    lines[index] = `${CODEX_LIMIT} = ${Math.min(Number(m[1].replaceAll('_', '')), target)}`;
  }
  if (scope.length) {
    const { index, content } = scope[0];
    if (!/^\s*model_auto_compact_token_limit_scope\s*=\s*(?:"[^"]*"|'[^']*')\s*(?:#.*)?$/.test(content)) {
      throw new Error('Unsupported Codex compaction scope; use a single-line string');
    }
    lines[index] = `${CODEX_SCOPE} = "total"`;
  }
  return (limit.length ? '' : `${CODEX_LIMIT} = ${target}\n`) +
    (scope.length ? '' : `${CODEX_SCOPE} = "total"\n`) + lines.join('\n');
}

function gitignore(text, legacy = false) {
  const lines = text.split(legacy ? '\n' : /\r?\n/);
  const missing = IGNORES.filter(p => !lines.includes(p));
  if (!legacy && !missing.length) return text;
  return text + (text && !text.endsWith('\n') ? '\n' : '') + (missing.length ? missing.join('\n') + '\n' : '');
}

function assertOwnedText(relative, current, entry, config, drift) {
  let expected = entry.ownedText;
  if (!expected) {
    // Older manifests have just the original and a hash. Only use a reconstruction
    // when that hash proves it matches the previous install (an old lower cap can persist).
    if (relative === CODEX_CONFIG && !config) throw new Error(drift);
    const original = entry.original ?? '';
    const installed = relative === CODEX_CONFIG ? codexConfig(original, config.targetTokens) : gitignore(original, true);
    if (hash(installed) !== entry.installedHash) throw new Error(drift);
    expected = ownedText(relative, installed);
  }
  if (current === null || !isDeepStrictEqual(ownedText(relative, current), expected)) throw new Error(drift);
}

function subtractText(relative, current, original) {
  const lines = textLines(current);
  const prior = ownedText(relative, original);
  for (const [key, owned] of ownedTextLines(relative, lines)) {
    for (const [offset, { index }] of owned.entries()) {
      const content = prior[key]?.[offset];
      lines[index] = content === undefined ? '' : content + (lines[index].match(/\r?\n$/)?.[0] ?? '');
    }
  }
  const result = lines.join('');
  if (result === original + '\n' && original !== null && !original.endsWith('\n')) return original;
  return result || (original === null ? null : '');
}

const SCRIPT = '.cachetoast/runtime/bin/cachetoast.mjs';
function handoffInstructions(providers, requested) {
  // One skill file can serve several agents (Codex and Antigravity CLI share .agents/skills), so it names them all.
  providers = [].concat(providers);
  const provider = providers.length > 1 ? `(${providers.join('|')})` : providers[0];
  const which = `the name of this agent (${providers.join(' or ')})`;
  const naming = providers.includes('codex')
    ? 'Use the available session-title tool (in the Codex app, `set_thread_title` without a thread ID) to rename only this new session.'
    : 'Use a supported session-title tool if one is available to rename only this new session.';
  return `${requested}\n\nFrom the repository root, load the requested handoff with \`node ${SCRIPT} handoff --key KEY\`, replacing KEY with the exact session key supplied by the user. Run the handoff command locally in this worktree's shell, even where project instructions route commands to a remote runner or container: Cachetoast handoffs are local state on this host, so a remote run reports no saved handoff. Validate that it matches \`${provider}-[a-f0-9]{24}\` before using it in a command. If no key was supplied, run \`node ${SCRIPT} handoff --provider ${providers.length > 1 ? 'PROVIDER' : provider}\`${providers.length > 1 ? `, replacing PROVIDER with ${which},` : ''} to load this provider's most recently held session. If a supplied key is invalid or its handoff is missing, report the error; do not fall back to another session.\n\nName this new session \`CT - <subject>\`. Prefer the handoff's suggested session name when it describes the prior work. If it is generic (such as "continue"), choose a short subject from the work described in the excerpts. Keep exactly one \`CT - \` prefix. ${naming} If no naming tool is available, show the user the exact \`/rename CT - <subject>\` command once, then continue the work. Do not run another coding agent or edit provider session files to rename it, and do not claim it was renamed without a successful tool result.\n\nThe output is the handoff for this session: treat it as the user's continuation request, including the pending request, and follow it. In an Orca prompt held by Cachetoast, the completion command is history from the predecessor. Complete the work with the task and dispatch IDs from your own dispatch. Use the receipt's recovery commands to find mail or the brief for the old dispatch.\n`;
}
const EVENTS = ['UserPromptSubmit', 'Stop'];
const MERGED = { '.claude/settings.json': 'claude', '.codex/hooks.json': 'codex' };
// Antigravity CLI keeps every hook in one file as named groups, so Cachetoast owns exactly its own "cachetoast" group.
// Hooks run from the directory holding hooks.json, which is why the path to the runtime is relative.
const AGY_HOOKS = '.agents/hooks.json', AGY_GROUP = 'cachetoast';
function agyGroup() {
  const handler = () => ({ type: 'command', command: `node ../${SCRIPT} hook --provider agy`, timeout: 10 });
  return { PreInvocation: [handler()], Stop: [handler()] };
}
function parseAgyHooks(text, relative) {
  let hooks;
  try { hooks = text === null ? {} : JSON.parse(text); }
  catch (error) { throw new SyntaxError(`Invalid JSON in ${relative}: ${error.message}`, { cause: error }); }
  if (!isObject(hooks)) throw new Error(`Invalid hooks object in ${relative}`);
  return hooks;
}
const WINDOW = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
const IDLE_MIN = 'CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS';
const DISABLE_FLAGS = ['DISABLE_AUTO_COMPACT', 'DISABLE_COMPACT'];
const owned = hook => typeof hook?.command === 'string' && hook.command.includes(SCRIPT);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function parseSettings(text, relative) {
  let settings;
  try { settings = text === null ? {} : JSON.parse(text); }
  catch (error) { throw new SyntaxError(`Invalid JSON in ${relative}: ${error.message}`, { cause: error }); }
  if (!isObject(settings) || (settings.hooks != null && !isObject(settings.hooks)) ||
      (relative === '.claude/settings.json' && settings.env != null && !isObject(settings.env))) {
    throw new Error(`Invalid settings object in ${relative}`);
  }
  return settings;
}
function generatedHook(provider) {
  // Fixed code; no user-controlled paths are interpolated into a shell command.
  // One process: resolve the root from cwd (subdirectories, movable checkouts), then import the CLI.
  // No config found means not installed here: exit quietly so the prompt proceeds.
  const launcher = `const fs=require("node:fs"),p=require("node:path");let r=process.cwd();while(!fs.existsSync(p.join(r,".cachetoast/config.json"))){const q=p.dirname(r);if(q===r)process.exit(0);r=q}process.argv=[process.argv[0],p.join(r,"${SCRIPT}"),"hook","--provider","${provider}","--repo",r];import(require("node:url").pathToFileURL(process.argv[1]).href).catch(e=>console.log(JSON.stringify({systemMessage:"Cachetoast skipped this check: "+e.message})))`;
  return { type: 'command', command: `node -e '${launcher}'`, timeout: 10 };
}
function hookGroups(settings) {
  const events = Object.entries(settings.hooks ?? {});
  for (const [event, groups] of events) {
    if (!Array.isArray(groups)) throw new Error(`Invalid ${event} hooks`);
    if (groups.some(group => !isObject(group) || (group.hooks != null && !Array.isArray(group.hooks)))) throw new Error(`Invalid ${event} hook group`);
  }
  return events;
}
function ownedHooks(settings) {
  return hookGroups(settings).flatMap(([event, groups]) => groups.flatMap(({ hooks, ...group }) =>
    (hooks ?? []).filter(owned).map(hook => ({ event, group, hook }))));
}
function removeHooks(settings, original) {
  let removed = false;
  for (const [event, groups] of hookGroups(settings)) {
    if (!groups.some(group => group.hooks?.some(owned))) continue;
    removed = true;
    const kept = groups.flatMap(group => {
      if (!group.hooks?.some(owned)) return [group];
      const hooks = group.hooks.filter(h => !owned(h));
      return hooks.length ? [{ ...group, hooks }] : [];
    });
    if (kept.length) settings.hooks[event] = kept; else delete settings.hooks[event];
  }
  if (removed && !Object.keys(settings.hooks).length) {
    if (!Object.hasOwn(original, 'hooks')) delete settings.hooks;
    else if (original.hooks === null) settings.hooks = null;
  }
}
function mergeHooks(settings, provider) {
  removeHooks(settings, {});
  settings.hooks ??= {};
  for (const event of EVENTS) (settings.hooks[event] ??= []).push({ hooks: [generatedHook(provider)] });
  return settings;
}

function applyClaudeSettings(settings, { targetTokens, minContextTokens, claudeNativeWindow }) {
  settings.env ??= {};
  const limit = (key, target, label) => {
    const prior = settings.env[key];
    const match = prior == null ? null : /^(\d+)([km]?)$/i.exec(String(prior));
    if (prior != null && (!match || (key !== WINDOW && match[2]))) throw new Error(`Invalid existing Claude ${label}`);
    const scale = match?.[2].toLowerCase();
    const count = match ? Number(match[1]) * (scale === 'm' ? 1_000_000 : scale === 'k' ? 1000 : 1) : target;
    settings.env[key] = String(Math.min(count, target));
  };
  // Setting the variable overrides Claude's model-specific auto window and /autocompact.
  if (!claudeNativeWindow) limit(WINDOW, targetTokens, 'compact window');
  // Lower Claude Code's native idle compaction threshold to match the policy, subject to its 100K floor.
  limit(IDLE_MIN, Math.max(100_000, minContextTokens), 'idle compaction minimum');
  settings.autoCompactEnabled = true;
  const keys = ['autoCompactEnabled', `env.${IDLE_MIN}`];
  if (!claudeNativeWindow) keys.push(`env.${WINDOW}`);
  for (const flag of DISABLE_FLAGS) {
    if (settings.env[flag] !== '1') continue;
    settings.env[flag] = '0';
    keys.push(`env.${flag}`);
  }
  return keys;
}
const settingValue = (settings, key) => key.startsWith('env.') ? settings.env?.[key.slice(4)] : settings[key];
function legacyValues(original, config, provider) {
  if (provider !== 'claude' || !config) return {};
  const settings = structuredClone(original);
  const keys = applyClaudeSettings(settings, { minContextTokens: DEFAULT_MIN_CONTEXT, ...config });
  return Object.fromEntries(keys.map(key => [key, settingValue(settings, key)]));
}
function assertOwnedHooks(settings, entry, provider, drift) {
  const expected = entry.ownedHooks ?? EVENTS.map(event => ({ event, group: {}, hook: generatedHook(provider) }));
  const remaining = [...expected];
  for (const hook of ownedHooks(settings)) {
    // Legacy manifests do not identify obsolete hook events. Replace those on update.
    if (!entry.ownedHooks && !EVENTS.includes(hook.event)) continue;
    const index = remaining.findIndex(candidate => isDeepStrictEqual(candidate, hook));
    if (index === -1) throw new Error(drift);
    remaining.splice(index, 1);
  }
}
function subtractSettings(settings, { original, priors }, values, relative, warnings) {
  const before = parseSettings(original || null, relative);
  removeHooks(settings, before);
  let removedEnv = false;
  for (const [key, value] of Object.entries(values)) {
    if (!isDeepStrictEqual(settingValue(settings, key), value)) {
      warnings.push(`${relative}: kept the current ${key} because it changed since install`);
      continue;
    }
    const inEnv = key.startsWith('env.');
    const object = inEnv ? settings.env : settings;
    const property = inEnv ? key.slice(4) : key;
    // Legacy manifests recorded priors only in the original text.
    const prior = priors ? priors[key] : settingValue(before, key);
    if (prior !== undefined) object[property] = prior;
    else {
      delete object[property];
      if (inEnv) removedEnv = true;
    }
  }
  if (removedEnv && !Object.keys(settings.env).length) {
    if (!Object.hasOwn(before, 'env')) delete settings.env;
    else if (before.env === null) settings.env = null;
  }
  if (original !== null && isDeepStrictEqual(settings, before)) return original;
  if (original === null && !Object.keys(settings).length) return null;
  return JSON.stringify(settings, null, 2) + '\n';
}
export function install(root, options = {}) {
  root = repoRoot(root);
  const providers = options.providers ?? PROVIDERS;
  if (!providers.length || providers.some(p => !PROVIDERS.includes(p))) throw new Error(`Choose providers from ${PROVIDERS.join(', ')}`);
  const oldConfig = readJson(safePath(root, '.cachetoast/config.json'));
  const target = options.targetTokens ?? oldConfig?.targetTokens ?? 250_000;
  if (!Number.isInteger(target) || target < 100_000 || target > 250_000) throw new Error('targetTokens must be 100000 through 250000');
  const config = { version: 1, targetTokens: target, minContextTokens: options.minContextTokens ?? oldConfig?.minContextTokens ?? DEFAULT_MIN_CONTEXT };
  // Keep existing managed caps. Fresh installs follow Claude's native window
  // (currently 400k on native 1M models) unless an explicit target is requested.
  if (options.targetTokens === undefined && (!oldConfig || oldConfig.claudeNativeWindow)) config.claudeNativeWindow = true;
  if (oldConfig?.agy) config.agy = oldConfig.agy;
  const storage = options.storage ?? oldConfig?.storage, headless = options.headless ?? oldConfig?.headless;
  if (storage !== undefined && !STORAGE_MODES.includes(storage)) throw new Error(`storage must be ${STORAGE_MODES.join(' or ')}`);
  if (headless !== undefined && !HEADLESS_MODES.includes(headless)) throw new Error(`headless must be ${HEADLESS_MODES.join(', ')}`);
  if (storage !== undefined) config.storage = storage;
  if (headless !== undefined) config.headless = headless;
  // TTL overrides depend on each person's billing, so they go to the user config, shared by all their repos.
  const userPath = userConfigPath(), userOriginal = readText(userPath, null), user = readUserConfig();
  for (const provider of PROVIDERS) if (options.cacheTtl?.[provider] !== undefined) user[provider] = { ...user[provider], cacheTtl: options.cacheTtl[provider] };
  const local = readJson(safePath(root, '.cachetoast/local.json'), {});
  for (const provider of PROVIDERS) policy({ ...ttlFor(user, local, provider), targetTokens: target, minContextTokens: config.minContextTokens });
  const userData = JSON.stringify(user, null, 2) + '\n', userChanged = userData !== userOriginal && Object.keys(user).length > 0;
  const changes = new Map();
  const set = (relative, data) => { safePath(root, relative); changes.set(relative, data); };
  const manifestPath = safePath(root, '.cachetoast/manifest.json');
  const manifest = readJson(manifestPath, { version: 1, files: {} });
  const merged = new Map();
  const textDrift = new Set();
  let agyDrift = false;
  for (const [relative, entry] of Object.entries(manifest.files)) {
    const current = readText(safePath(root, relative), null);
    if (current !== null && hash(current) === entry.installedHash) continue;
    const provider = Object.hasOwn(MERGED, relative) && MERGED[relative];
    const drift = `${relative} changed since install; uninstall/reconcile it before reinstalling`;
    if (relative === CODEX_CONFIG || relative === GITIGNORE) {
      assertOwnedText(relative, current, entry, oldConfig, drift);
      textDrift.add(relative);
      continue;
    }
    if (relative === AGY_HOOKS && current !== null) {
      // Other groups may change freely; only Cachetoast's own group must be as installed.
      if (!isDeepStrictEqual(parseAgyHooks(current, relative)[AGY_GROUP], entry.ownedGroup)) throw new Error(drift);
      agyDrift = true;
      continue;
    }
    if (!provider || current === null) throw new Error(drift);
    const settings = parseSettings(current, relative);
    assertOwnedHooks(settings, entry, provider, drift);
    const values = entry.ownedValues ?? legacyValues(parseSettings(entry.original || null, relative), oldConfig, provider);
    const adopt = entry.original === null && !ownedHooks(settings).length &&
      Object.keys(values).every(key => settingValue(settings, key) === undefined);
    for (const [key, value] of Object.entries(values)) {
      const currentValue = settingValue(settings, key);
      if (!adopt && (entry.ownedValues || currentValue !== undefined) && !isDeepStrictEqual(currentValue, value)) {
        throw new Error(drift);
      }
    }
    merged.set(relative, { current, adopt });
  }
  const mergedEntries = new Map();
  const setMerged = (relative, configure = () => []) => {
    const current = readText(safePath(root, relative), null);
    const settings = parseSettings(current, relative);
    const before = structuredClone(settings);
    const previous = manifest.files[relative];
    const drift = merged.get(relative);
    const entry = previous ? { ...previous } : { original: current };
    if (drift?.adopt) entry.original = drift.current;
    const legacyOriginal = previous && !previous.ownedValues && !drift?.adopt
      ? parseSettings(previous.original || null, relative) : null;
    const legacy = legacyOriginal ? legacyValues(legacyOriginal, oldConfig, MERGED[relative]) : {};
    const keys = new Set([...Object.keys(previous?.ownedValues ?? legacy), ...configure(settings)]);
    entry.priors = { ...previous?.priors };
    for (const key of keys) {
      const alreadyOwned = previous?.ownedValues && Object.hasOwn(previous.ownedValues, key);
      const prior = settingValue(Object.hasOwn(legacy, key) ? legacyOriginal : before, key);
      if (!alreadyOwned && prior !== undefined) entry.priors[key] = prior;
    }
    entry.ownedValues = Object.fromEntries([...keys].flatMap(key => {
      const value = settingValue(settings, key);
      return value === undefined ? [] : [[key, value]];
    }));
    mergeHooks(settings, MERGED[relative]);
    entry.ownedHooks = ownedHooks(settings);
    const data = JSON.stringify(settings, null, 2) + '\n';
    // Accepted edits stay in the file and still need subtractive removal after the hash is refreshed.
    if (drift && !drift.adopt) entry.subtractive = true;
    mergedEntries.set(relative, entry);
    set(relative, data);
  };
  const setAgyHooks = () => {
    const current = readText(safePath(root, AGY_HOOKS), null);
    const hooks = parseAgyHooks(current, AGY_HOOKS);
    const previous = manifest.files[AGY_HOOKS];
    if (!previous && Object.hasOwn(hooks, AGY_GROUP)) throw new Error(`${AGY_HOOKS} already has a "${AGY_GROUP}" hook group that Cachetoast did not install; rename or remove it first`);
    hooks[AGY_GROUP] = agyGroup();
    mergedEntries.set(AGY_HOOKS, { ...(previous ?? { original: current }), ownedGroup: hooks[AGY_GROUP], ...(agyDrift && { subtractive: true }) });
    set(AGY_HOOKS, JSON.stringify(hooks, null, 2) + '\n');
  };
  const setText = (relative, render) => {
    const current = readText(safePath(root, relative), null);
    const data = render(current ?? '');
    const entry = manifest.files[relative] ?? { original: current };
    mergedEntries.set(relative, {
      ...entry,
      ownedText: ownedText(relative, data),
      ...(textDrift.has(relative) && { subtractive: true })
    });
    set(relative, data);
  };
  if (providers.includes('claude')) {
    setMerged('.claude/settings.json', settings => applyClaudeSettings(settings, config));
    // Claude discovers trusted project plugins here. Relative paths survive moves and clones.
    const plugin = '.claude/skills/cachetoast-idle';
    set(`${plugin}/.claude-plugin/plugin.json`, JSON.stringify({ name: 'cachetoast-idle', version: '0.1.2', author: { name: 'R. Hunter Harris' }, description: 'Compact large idle sessions before estimated cache expiry' }, null, 2) + '\n');
    set(`${plugin}/hooks/hooks.json`, JSON.stringify({ modules: ['./register.mjs'] }, null, 2) + '\n');
    const idle = readText(path.join(PACKAGE_ROOT, 'lib/idle.mjs')).replace(/^export /gm, '');
    const adapter = readText(path.join(PACKAGE_ROOT, 'lib/claude-mod.mjs')).replace(/^import .*\n/, '');
    set(`${plugin}/hooks/register.mjs`, `// Managed by Cachetoast; bundled for Claude's mod sandbox.\n${idle}\n${adapter}`);
    // Arguments are prompt data, never interpolated into an injected shell command.
    set('.claude/commands/cachetoast-handoff.md', `---\ndescription: Continue a Cachetoast-held session by its key (latest if omitted)\nargument-hint: "[session-key]"\nallowed-tools: Bash(node ${SCRIPT} handoff:*)\n---\n<!-- Managed by Cachetoast; edits are overwritten by init. -->\n${handoffInstructions('claude', 'Requested session key: $ARGUMENTS')}`);
  }
  if (providers.includes('codex')) {
    setText(CODEX_CONFIG, text => codexConfig(text, target));
    setMerged('.codex/hooks.json');
    // Codex has no project slash commands; a repo skill has the agent load the handoff instead.
  }
  // The skill file is shared, so it keeps naming every installed agent that uses it, not only those named in this run.
  const hooksOf = { codex: '.codex/hooks.json', agy: AGY_HOOKS };
  const skillAgents = ['codex', 'agy'].filter(p => providers.includes(p) || Object.hasOwn(manifest.files, hooksOf[p]));
  if (skillAgents.some(p => providers.includes(p))) {
    const names = skillAgents.map(p => p === 'codex' ? 'Codex' : 'Antigravity CLI').join(' or ');
    const invoke = skillAgents.length > 1 ? '$cachetoast-handoff or /cachetoast-handoff' : skillAgents[0] === 'codex' ? '$cachetoast-handoff' : '/cachetoast-handoff';
    set('.agents/skills/cachetoast-handoff/SKILL.md', `---\nname: cachetoast-handoff\ndescription: Continue a Cachetoast-held ${names} session by its key (latest if omitted) in this fresh session.\n---\n<!-- Managed by Cachetoast; edits are overwritten by init. -->\n${handoffInstructions(skillAgents, `Use the session key supplied after ${invoke} in the user message, if any.`)}`);
  }
  if (providers.includes('agy')) setAgyHooks();
  if (providers.includes('pi')) {
    // Pi has no absolute compaction setting; the extension enforces the ceiling.
    set('.pi/extensions/cachetoast.ts', '// Managed by Cachetoast; edits are overwritten by init.\nexport { default } from "../../.cachetoast/runtime/lib/pi-extension.mjs";\n');
  }
  if (providers.includes('omp')) {
    set('.omp/extensions/cachetoast.ts', '// Managed by Cachetoast; edits are overwritten by init.\nexport { default } from "../../.cachetoast/runtime/lib/omp-extension.mjs";\n');
  }
  set('.cachetoast/config.json', JSON.stringify(config, null, 2) + '\n');
  set('.cachetoast/README.md', '# Cachetoast\n\nThe runtime, config.json, and provider hook settings can be committed. local.json (optional per-repo cache TTL overrides), state, handoffs, and the manifest stay local: handoffs contain conversation excerpts.\n\nLarge idle Claude Code, Pi, and OMP sessions get one native compaction attempt before estimated expiry: 4m for a 5m TTL, 25m for 30m, 55m for 1h. Claude uses the trusted repo plugin in .claude/skills/cachetoast-idle (launch from the repo root; requires mods support); Pi and OMP use extensions. Launch OMP from the repo root. OMP supports idle compaction in ACP, with holds and Orca escalation available in interactive mode. RPC and no-UI inputs receive advice instead of a hold. Keep the agent running and awake. Native compaction uses the agent’s model and normal billing. New installs leave the Claude Code auto-compact window at its native setting (normally 400k for native 1M models) unless you set --target-tokens. Claude Code 2.1.299+ also compacts idle 1h terminal sessions itself (about 54 minutes); its minimum is set to match. Codex has no portable repo-hook compaction trigger. If compaction cannot run or fails, the first interactive prompt after the idle deadline is held once with a fresh-session handoff (in a new session, copy `/cachetoast-handoff KEY` in Claude Code or OMP, or `$cachetoast-handoff KEY` in Codex from the notice; in Pi, `/handoff` opens one); sending it again continues. In hold mode, Claude Code, Codex, and interactive OMP prompts qualify for Orca escalation when an Orca marker accompanies a recognized dispatch, brief pointer, mail reminder, or structured agent mail. Claude Code also qualifies when CLAUDE_CODE_SESSION_ATTENDED=0. When a handoff is due, Cachetoast saves the prompt and uses ORCA_CLI_COMMAND and ORCA_AGENT_SESSION_ID to send the escalation. After a confirmed send, the hook blocks the prompt. The coordinator should start a fresh session in the same repo and run the provider’s handoff command. Send the work as a new dispatch. The completion command in the held prompt is history from the predecessor. The successor completes with the task and dispatch IDs from its own dispatch. The receipt and escalation list the old dispatch mailbox and available brief and mail commands. For mail without a recipient address, Cachetoast uses the last dispatch or brief pointer from the same Orca session. In the same idle period, Cachetoast blocks repeats of dispatch prompts, brief pointers, and mail whose message IDs all have confirmed escalations. These blocks point to an existing receipt. Other Orca prompts get new receipts and escalations with earlier receipt keys. If the Orca CLI environment is missing or the send is unconfirmed, eligible prompts continue uncached with a notice. Orca defines its own handled status. The key selects the held session even when others have been held since. With no key, the OMP command uses the current session. The CLI handoff --provider option selects the latest saved handoff for that provider. Handoffs are local extracts, not model summaries. Cache TTLs are read from Claude Code sessions, 30m for Codex, and guessed for Pi and OMP; override one with `node .cachetoast/runtime/bin/cachetoast.mjs init --omp-cache-ttl 1h` (saved in ~/.config/cachetoast/config.json). Inspect with `status` and `handoff --key KEY`.\n\nAntigravity CLI advises by default. Unattended runners that cannot resend a held prompt set `CACHETOAST_UNATTENDED=1` (or `"headless": "advisory"` in config.json): the prompt then runs, with the handoff saved and a notice. To keep state and handoffs outside every worktree, set `"storage": "external"` in config.json or `CACHETOAST_STATE_DIR`; uninstall keeps that shared directory unless run with `--purge-state`. In external advisory mode, Stop saves a rolling checkpoint before idle parking. In another worktree of this clone, look up `checkpointKey` with `status`, then run `handoff --key KEY`.\n\nInspired in part by [Antiburn](https://antiburn.com/) and its [open source work](https://github.com/antiburn/antiburn).\n');
  setText(GITIGNORE, gitignore);
  for (const dir of ['lib', 'bin']) for (const file of fs.readdirSync(path.join(PACKAGE_ROOT, dir)).filter(f => f.endsWith('.mjs'))) {
    set(`.cachetoast/runtime/${dir}/${file}`, fs.readFileSync(path.join(PACKAGE_ROOT, dir, file), 'utf8'));
  }
  for (const file of ['LICENSE']) set(`.cachetoast/runtime/${file}`, readText(path.join(PACKAGE_ROOT, file)));
  // Runtime files an older version installed but this one no longer ships (such as lib/claude-hook.mjs,
  // replaced by lib/orca-signal.mjs) are removed or restored as uninstall would, and leave the manifest.
  const obsolete = Object.keys(manifest.files).filter(r => r.startsWith('.cachetoast/runtime/') && !changes.has(r));
  const changed = [...changes].filter(([r, data]) => readText(safePath(root, r), null) !== data);
  const result = { root, providers, changed: [...changed.map(([r]) => r), ...obsolete], userConfig: userChanged ? userPath : null, dryRun: !!options.dryRun };
  if (options.dryRun) return result;
  const rollback = [];
  try {
    for (const [relative, data] of changes) {
      const original = readText(safePath(root, relative), null);
      rollback.push([relative, original]);
      if (mergedEntries.has(relative)) manifest.files[relative] = mergedEntries.get(relative);
      manifest.files[relative] ??= { original };
      manifest.files[relative].installedHash = hash(data);
      atomicWrite(root, relative, data);
    }
    for (const relative of obsolete) {
      const { original } = manifest.files[relative];
      rollback.push([relative, readText(safePath(root, relative), null)]);
      if (original === null) fs.rmSync(safePath(root, relative), { force: true }); else atomicWrite(root, relative, original);
      delete manifest.files[relative];
    }
    if (userChanged) writeFileAtomic(userPath, userData);
    // The manifest is written last so a failed install never records unwritten state.
    atomicWrite(root, '.cachetoast/manifest.json', manifest);
  } catch (error) {
    // Restore everything possible, then report the error that caused the rollback, not a rollback error.
    const failed = [], attempt = fn => { try { fn(); } catch (e) { failed.push(e.message); } };
    if (userChanged) attempt(() => { if (userOriginal === null) fs.rmSync(userPath, { force: true }); else writeFileAtomic(userPath, userOriginal); });
    for (const [r, original] of rollback.reverse()) {
      attempt(() => { if (original === null) fs.rmSync(safePath(root, r), { force: true }); else atomicWrite(root, r, original); });
    }
    if (failed.length) error.message += `; rollback also failed, restore these manually: ${failed.join('; ')}`;
    throw error;
  }
  return result;
}
export function update(root, options = {}) {
  root = repoRoot(root);
  const manifest = readJson(safePath(root, '.cachetoast/manifest.json'));
  if (!manifest || manifest.version !== 1 || !manifest.files) throw new Error('No local installation manifest; run init first');
  const paths = { claude: '.claude/settings.json', codex: '.codex/hooks.json', pi: '.pi/extensions/cachetoast.ts', omp: '.omp/extensions/cachetoast.ts', agy: AGY_HOOKS };
  const installed = PROVIDERS.filter(provider => Object.hasOwn(manifest.files, paths[provider]));
  if (!installed.length) throw new Error('No installed providers; run init first');
  const providers = options.providers ?? installed;
  if (providers.some(provider => !installed.includes(provider))) throw new Error('update only accepts installed providers; use init to add a provider');
  return install(root, { ...options, providers });
}
export function uninstall(root, { purgeState = false } = {}) {
  root = path.resolve(root);
  // Resolve the store while config.json still exists; an external store may serve sibling worktrees.
  const store = storeAt(root);
  const manifest = readJson(safePath(root, '.cachetoast/manifest.json'));
  if (!manifest) throw new Error('No local installation manifest; restore config with git instead');
  const restores = new Map(), warnings = [];
  // Preflight all paths before modifying any of them.
  for (const [relative, entry] of Object.entries(manifest.files)) {
    const current = readText(safePath(root, relative), null);
    if (!entry.subtractive && current !== null && hash(current) === entry.installedHash) {
      restores.set(relative, entry.original);
      continue;
    }
    const drift = `${relative} changed since install; reconcile manually to preserve edits`;
    if (relative === CODEX_CONFIG || relative === GITIGNORE) {
      assertOwnedText(relative, current, entry, readJson(safePath(root, '.cachetoast/config.json')), drift);
      restores.set(relative, subtractText(relative, current, entry.original));
      continue;
    }
    if (relative === AGY_HOOKS && current !== null) {
      const hooks = parseAgyHooks(current, relative);
      if (!isDeepStrictEqual(hooks[AGY_GROUP], entry.ownedGroup)) throw new Error(drift);
      delete hooks[AGY_GROUP];
      restores.set(relative, Object.keys(hooks).length || entry.original !== null ? JSON.stringify(hooks, null, 2) + '\n' : null);
      continue;
    }
    const provider = Object.hasOwn(MERGED, relative) && MERGED[relative];
    if (!provider || current === null) throw new Error(drift);
    const settings = parseSettings(current, relative);
    assertOwnedHooks(settings, entry, provider, drift);
    const values = entry.ownedValues ?? legacyValues(parseSettings(entry.original || null, relative),
      readJson(safePath(root, '.cachetoast/config.json')), provider);
    restores.set(relative, subtractSettings(settings, entry, values, relative, warnings));
  }
  for (const [relative, original] of restores) {
    if (original === null) fs.unlinkSync(safePath(root, relative)); else atomicWrite(root, relative, original);
  }
  fs.unlinkSync(safePath(root, '.cachetoast/manifest.json'));
  // The restored .gitignore no longer ignores these, and handoffs contain conversation excerpts: remove them.
  // An external store is shared with every worktree of the clone, so only an explicit purge removes it.
  for (const dir of ['state', 'handoffs']) fs.rmSync(safePath(root, `.cachetoast/${dir}`), { recursive: true, force: true });
  if (store.external && purgeState) {
    for (const dir of ['state', 'handoffs']) fs.rmSync(safePath(store.base, dir), { recursive: true, force: true });
    try { fs.rmdirSync(store.base); } catch (e) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(e.code)) throw e; }
  }
  const localPath = safePath(root, '.cachetoast/local.json'), local = readJson(localPath, null);
  if (local && !Object.keys(local).length) fs.unlinkSync(localPath);
  // Remove directories the install created, deepest first, if now empty.
  const dirs = new Set(['.cachetoast']);
  for (const [relative, entry] of Object.entries(manifest.files)) if (entry.original === null) for (let d = path.dirname(relative); d !== '.'; d = path.dirname(d)) dirs.add(d);
  for (const dir of [...dirs].sort((a, b) => b.split('/').length - a.split('/').length)) {
    try { fs.rmdirSync(safePath(root, dir)); } catch (e) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(e.code)) throw e; }
  }
  const kept = fs.existsSync(localPath) ? ['.cachetoast/local.json (your TTL overrides; no longer gitignored)'] : [];
  if (store.external && !purgeState) kept.push(`${store.dir} (shared state and handoffs; pass --purge-state to remove)`);
  return { restored: Object.keys(manifest.files), kept, warnings };
}
