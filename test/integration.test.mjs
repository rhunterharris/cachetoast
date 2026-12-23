import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { install, update, uninstall, detectProviders } from '../lib/install.mjs';
import { handleHook, handoffFor, handoffName, handoffPrompt, configAt, policyFor, ttlChoice, statePath, RECEIPT_RETENTION_MS } from '../lib/runtime.mjs';
import { hash, keyFor, readJson, safePath, atomicWrite, withFileLock } from '../lib/storage.mjs';
import { readTranscript } from '../lib/transcript.mjs';

// Child processes inherit this test process's environment unless a fixture supplies its own.
// Scrub the host's orchestration environment before loading any fixtures.
test.before(() => {
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('ORCA_') || name === 'CLAUDE_CODE_SESSION_ATTENDED' || name === 'CLAUDE_CODE_ENTRYPOINT') delete process.env[name];
  }
});

// Each test gets its own user config so TTLs never leak between tests or from the real home directory.
test.beforeEach(() => { process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cachetoast-user-')); });
test.afterEach(() => { fs.rmSync(process.env.XDG_CONFIG_HOME, { recursive: true, force: true }); });
const fixture = t => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cachetoast test $ space-')); t.after(() => { fs.chmodSync(root, 0o700); fs.rmSync(root, { recursive: true, force: true }); }); return root; };
const write = (root, file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
// Synthetic transcript reporting a context size and model-response time; Claude records also report a cache write's TTL.
const usageRecord = (provider, tokens, at = 0, text = 'Parser added. Still need tests.', ttl) => {
  const cache_creation = ttl && { [`ephemeral_${ttl}_input_tokens`]: 1000 };
  return provider === 'claude'
    ? { type: 'assistant', timestamp: new Date(at).toISOString(), message: { content: text, usage: { input_tokens: tokens, cache_creation } } }
    : { type: 'event_msg', timestamp: new Date(at).toISOString(), payload: { type: 'token_count', info: { last_token_usage: { total_tokens: tokens } } } };
};
const transcript = (root, provider, ...usage) => {
  write(root, `${provider}.jsonl`, JSON.stringify(usageRecord(provider, ...usage)) + '\n');
  return path.join(root, `${provider}.jsonl`);
};
const hook = (root, provider, event, now, extra = {}) => handleHook(root, provider, { session_id: 's1', cwd: root, hook_event_name: event, ...extra }, { now });
const cliPath = '.cachetoast/runtime/bin/cachetoast.mjs';
const runCli = (root, args, input, cwd = root, execArgv = []) => spawnSync(process.execPath, [...execArgv, path.join(root, cliPath), ...args], { cwd, input, encoding: 'utf8', timeout: 10_000 });

test('bootstrap merges, is idempotent, preserves earlier limits, and restores original bytes', t => {
  const root = fixture(t);
  const claude = JSON.stringify({ autoCompactEnabled: false, permissions: { allow: ['Read'] }, env: { OTHER: 'yes', DISABLE_AUTO_COMPACT: '1' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo kept' }] }] } });
  const toml = 'model_auto_compact_token_limit = 180_000\nmodel_auto_compact_token_limit_scope = "body_after_prefix"\n[model_providers.custom]\nmodel_auto_compact_token_limit = 900000\n';
  write(root, '.claude/settings.json', claude); write(root, '.codex/config.toml', toml); write(root, 'AGENTS.md', 'Original instructions\n');
  const providers = ['claude', 'codex', 'pi', 'omp'];
  install(root, { providers }); assert.equal(install(root, { providers }).changed.length, 0);
  const settings = readJson(path.join(root, '.claude/settings.json'));
  assert.equal(settings.env.OTHER, 'yes'); assert.equal(settings.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '400000');
  assert.equal(settings.env.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS, '100000');
  assert.equal(settings.autoCompactEnabled, true); assert.equal(settings.env.DISABLE_AUTO_COMPACT, '0');
  assert.deepEqual(Object.keys(settings.hooks).sort(), ['Stop', 'UserPromptSubmit']);
  assert.equal(settings.hooks.Stop.length, 2);
  assert.equal(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), 'Original instructions\n');
  const config = fs.readFileSync(path.join(root, '.codex/config.toml'), 'utf8');
  assert.match(config, /model_auto_compact_token_limit_scope = "total"/); assert.match(config, /^model_auto_compact_token_limit = 180000/);
  const command = fs.readFileSync(path.join(root, '.claude/commands/cachetoast-handoff.md'), 'utf8');
  assert.match(command, /Requested session key: \$ARGUMENTS/);
  assert.match(command, /handoff --key KEY/); assert.match(command, /handoff --provider claude/);
  assert.match(command, /\/rename CT - <subject>/);
  assert.doesNotMatch(command, /!`/);
  const skill = fs.readFileSync(path.join(root, '.agents/skills/cachetoast-handoff/SKILL.md'), 'utf8');
  assert.match(skill, /handoff --key KEY/); assert.match(skill, /handoff --provider codex/);
  assert.match(skill, /set_thread_title/); assert.match(skill, /without a thread ID/);
  hook(root, 'claude', 'UserPromptSubmit', 0, { prompt: 'Leaves state behind' });
  uninstall(root);
  assert.deepEqual(fs.readdirSync(root).sort(), ['.claude', '.codex', 'AGENTS.md']);
  assert.deepEqual(fs.readdirSync(path.join(root, '.codex')).sort(), ['config.toml']);
  assert.equal(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'), claude);
  assert.equal(fs.readFileSync(path.join(root, '.codex/config.toml'), 'utf8'), toml);
});
for (const mode of ['direct uninstall', 'update then uninstall', 'legacy manifest']) {
  test(`text config preserves foreign edits during ${mode}`, t => {
    const root = fixture(t);
    const codex = '.codex/config.toml', ignore = '.gitignore';
    const originalLimit = 'model_auto_compact_token_limit = 180_000 # existing limit';
    const originalScope = 'model_auto_compact_token_limit_scope = "body_after_prefix"';
    const originalIgnore = '.cachetoast/state/\r\noriginal/\r\n';
    const foreignToml = '\nmodel_instructions = """\n[example]\nmodel_auto_compact_token_limit = 900000\n"""\n';
    const foreignTable = '[example]\nmodel_auto_compact_token_limit = 800000\n';
    const originalToml = [originalLimit, originalScope, ''].join('\n');
    const read = file => fs.readFileSync(path.join(root, file), 'utf8');
    write(root, codex, originalToml);
    write(root, ignore, originalIgnore);
    install(root, { providers: ['codex'] });
    if (mode === 'legacy manifest') {
      const file = '.cachetoast/manifest.json';
      const manifest = readJson(path.join(root, file));
      for (const relative of [codex, ignore]) delete manifest.files[relative].ownedText;
      // The old installer appended a duplicate when the existing entry ended in CRLF.
      const oldIgnore = originalIgnore + '.cachetoast/state/\n.cachetoast/handoffs/\n.cachetoast/manifest.json\n.cachetoast/local.json\n';
      write(root, ignore, oldIgnore);
      manifest.files[ignore].installedHash = hash(oldIgnore);
      atomicWrite(root, file, manifest);
    }
    write(root, codex, foreignToml + read(codex) + foreignTable);
    write(root, ignore, '# Keep this comment\r\n' + read(ignore) + 'foreign/');

    if (mode !== 'direct uninstall') {
      update(root, { targetTokens: 160000 });
      assert.match(read(codex), /^model_auto_compact_token_limit = 160000$/m);
      assert.equal(update(root).changed.length, 0);
    }
    uninstall(root);
    assert.equal(read(codex), foreignToml + originalToml + foreignTable);
    assert.equal(read(ignore), '# Keep this comment\r\n' + originalIgnore + 'foreign/');
  });
}

test('text config preflights missing, modified, or duplicated owned lines', t => {
  const root = fixture(t);
  install(root, { providers: ['codex'] });
  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  const manifest = '.cachetoast/manifest.json';
  const before = read(manifest);
  const codex = '.codex/config.toml', ignore = '.gitignore';
  for (const [file, edit] of [
    [codex, text => text.replace('250000', '180000')],
    [codex, text => text.replace(' = "total"', ' = "body_after_prefix"')],
    [codex, text => text.replace(/^.*_scope.*\n/m, '')],
    [codex, text => text + 'model_auto_compact_token_limit = 250000\n'],
    [ignore, text => text.replace('.cachetoast/state/', '#.cachetoast/state/')],
    [ignore, text => text + '.cachetoast/handoffs/\n'],
    [ignore, () => null]
  ]) {
    const original = read(file);
    const edited = edit(original);
    if (edited === null) fs.unlinkSync(path.join(root, file));
    else write(root, file, edited);
    for (const operation of [update, uninstall]) {
      assert.throws(() => operation(root), error => error.message.startsWith(`${file} changed since install`));
      assert.equal(read(manifest), before);
      assert.equal(fs.existsSync(path.join(root, file)), edited !== null);
      if (edited !== null) assert.equal(read(file), edited);
    }
    write(root, file, original);
  }
});

test('subtractive text uninstall keeps emptied original files and removes generated entries', t => {
  const root = fixture(t);
  write(root, '.gitignore', 'original/\n');
  install(root, { providers: ['codex'] });
  const file = path.join(root, '.gitignore');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('original/\n', ''));
  fs.appendFileSync(path.join(root, '.codex/config.toml'), 'foreign = true');
  uninstall(root);
  assert.equal(fs.readFileSync(file, 'utf8'), '');
  assert.equal(fs.readFileSync(path.join(root, '.codex/config.toml'), 'utf8'), 'foreign = true');
});

test('reinstall replaces hooks from older versions and keeps unrelated ones', t => {
  const root = fixture(t);
  const old = { type: 'command', command: `node -e '...p.join(r,".cachetoast/runtime/bin/cachetoast.mjs")...'` };
  write(root, '.codex/hooks.json', JSON.stringify({ hooks: { PostToolUse: [{ matcher: '.*', hooks: [old] }], Stop: [{ hooks: [old, { type: 'command', command: 'echo kept' }] }] } }));
  install(root, { providers: ['codex'] });
  const hooks = readJson(path.join(root, '.codex/hooks.json')).hooks;
  assert.deepEqual(Object.keys(hooks).sort(), ['Stop', 'UserPromptSubmit']);
  assert.deepEqual(hooks.Stop[0].hooks, [{ type: 'command', command: 'echo kept' }]);
  assert.equal(hooks.Stop.length, 2);
});
test('dry-run and malformed settings never partially mutate a repo', t => {
  const root = fixture(t); install(root, { dryRun: true }); assert.deepEqual(fs.readdirSync(root), []);
  write(root, '.codex/hooks.json', 'not JSON');
  assert.throws(() => install(root)); assert.equal(fs.existsSync(path.join(root, '.claude/settings.json')), false);
});
test('TTL overrides are set once per user, shared by repos, and overridable per repo', t => {
  const root = fixture(t), other = fixture(t);
  install(root, { cacheTtl: { claude: '1h', pi: '30m' }, targetTokens: 200000, minContextTokens: 50000 });
  assert.equal(install(root).changed.length, 0);
  const committed = readJson(path.join(root, '.cachetoast/config.json'));
  assert.equal(JSON.stringify(committed).includes('cacheTtl'), false);
  assert.equal(fs.existsSync(path.join(root, '.cachetoast/local.json')), false);
  assert.match(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), /^\.cachetoast\/local\.json$/m);
  const c = configAt(root);
  assert.equal(policyFor(c, 'pi').idleMs, 1_500_000);
  assert.equal(policyFor(c, 'claude').targetTokens, 200000); assert.equal(policyFor(c, 'codex').minContextTokens, 50000);
  // Claude's idle compaction cannot go below 100K, and a lower earlier setting is kept.
  assert.equal(readJson(path.join(root, '.claude/settings.json')).env.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS, '100000');
  // Observed beats configured beats guessed.
  assert.deepEqual(ttlChoice(c, 'claude', { observedTtl: '5m' }), { cacheTtl: '5m', ttlSource: 'observed' });
  assert.deepEqual(ttlChoice(c, 'pi', { guessedTtl: '1h' }), { cacheTtl: '30m', ttlSource: 'configured' });
  assert.deepEqual(ttlChoice(c, 'codex'), { cacheTtl: '30m', ttlSource: 'guessed' });
  // A second repo installs with no TTL flags and inherits them.
  install(other);
  assert.equal(configAt(other).ttl.claude, '1h'); assert.equal(configAt(other).ttl.codex, undefined);
  write(other, '.cachetoast/local.json', JSON.stringify({ claude: { cacheTtl: '5m' } }));
  assert.equal(configAt(other).ttl.claude, '5m'); assert.equal(configAt(root).ttl.claude, '1h');
  const before = fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME, 'cachetoast/config.json'), 'utf8');
  assert.throws(() => install(root, { cacheTtl: { pi: '2h' } }), /Unknown cache TTL/);
  assert.equal(fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME, 'cachetoast/config.json'), 'utf8'), before);
});
test('init detects installed agents and asks nothing', t => {
  const home = fixture(t), bin = fixture(t);
  write(bin, 'codex', '#!/bin/sh\n'); fs.chmodSync(path.join(bin, 'codex'), 0o755); write(bin, 'pi', 'not executable');
  fs.mkdirSync(path.join(home, '.claude'));
  assert.deepEqual(detectProviders({ HOME: home, PATH: bin }), ['claude', 'codex']);
  assert.deepEqual(detectProviders({ HOME: home, PATH: '' }), ['claude']);
  // Node alone, not its install directory: globally installed agents (e.g. pi) live beside it.
  const root = fixture(t), nodeBin = fixture(t); fs.symlinkSync(process.execPath, path.join(nodeBin, 'node'));
  const init = spawnSync(process.execPath, [path.resolve('bin/cachetoast.mjs'), 'init'], { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: home, PATH: `${bin}:${nodeBin}` } });
  assert.equal(init.status, 0, init.stderr);
  assert.match(init.stdout, /installed .* \(Claude Code, Codex\)\./); assert.match(init.stdout, /Codex: review \/hooks\./);
  assert.equal(fs.existsSync(path.join(process.env.XDG_CONFIG_HOME, 'cachetoast')), false);
});
test('init reports directories it could not search for agents', { skip: process.getuid?.() === 0 && 'root ignores permissions' }, t => {
  const home = fixture(t), bin = fixture(t), locked = fixture(t);
  write(bin, 'pi', 'not executable'); fs.chmodSync(locked, 0o000);
  const unreadable = new Set();
  assert.deepEqual(detectProviders({ HOME: home, PATH: `${bin}:${locked}` }, unreadable), []);
  assert.deepEqual([...unreadable], [locked]);
  const init = spawnSync(process.execPath, [path.resolve('bin/cachetoast.mjs'), 'init'], { cwd: fixture(t), encoding: 'utf8', env: { ...process.env, HOME: home, PATH: locked } });
  assert.equal(init.status, 1); assert.match(init.stderr, /No Claude Code, Codex, Pi, OMP, or Antigravity CLI installation found \(permission denied checking .*\); pass --provider/);
});
test('a failed install reports its cause even when rollback also fails', t => {
  const root = fixture(t), { renameSync, rmSync } = fs;
  t.after(() => Object.assign(fs, { renameSync, rmSync }));
  fs.renameSync = (from, to) => { if (to.includes('.cachetoast/runtime/')) throw Object.assign(new Error('EACCES: runtime write'), { code: 'EACCES' }); return renameSync(from, to); };
  fs.rmSync = (file, options) => { if (file.endsWith('settings.json')) throw new Error('EPERM: rollback rm'); return rmSync(file, options); };
  assert.throws(() => install(root, { providers: ['claude'] }), /^Error: EACCES: runtime write; rollback also failed, restore these manually: EPERM: rollback rm$/);
  Object.assign(fs, { renameSync, rmSync });
  // Everything except the file whose rollback failed was restored.
  assert.equal(fs.existsSync(path.join(root, '.cachetoast/config.json')), false);
  assert.equal(fs.existsSync(path.join(root, '.claude/settings.json')), true);
});
test('update previews and refreshes installed providers while preserving policy and handoffs', t => {
  const root = fixture(t);
  write(root, '.codex/config.toml', '[shell_environment_policy]\ninherit = "core"\n');
  install(root, { providers: ['codex', 'pi'], targetTokens: 180000, minContextTokens: 50000 });
  const key = keyFor('codex', 's1');
  hook(root, 'codex', 'UserPromptSubmit', 0, { prompt: 'Keep my session' });
  write(root, `.cachetoast/handoffs/${key}.md`, 'Saved handoff\n');
  // Simulate a previous package's runtime recorded by its installer.
  const runtime = '.cachetoast/runtime/lib/runtime.mjs';
  const old = fs.readFileSync(path.join(root, runtime), 'utf8') + '\n// Previous runtime\n';
  write(root, runtime, old);
  const manifest = readJson(path.join(root, '.cachetoast/manifest.json'));
  manifest.files[runtime].installedHash = hash(old);
  atomicWrite(root, '.cachetoast/manifest.json', manifest);
  const preserved = ['.codex/config.toml', '.cachetoast/config.json', statePath(key), `.cachetoast/handoffs/${key}.md`];
  const snapshot = Object.fromEntries([...Object.keys(manifest.files), '.cachetoast/manifest.json', ...preserved].map(file => [file, fs.readFileSync(path.join(root, file), 'utf8')]));
  fs.mkdirSync(path.join(root, 'nested'));
  const run = args => spawnSync(process.execPath, [path.resolve('bin/cachetoast.mjs'), 'update', ...args], { cwd: path.join(root, 'nested'), encoding: 'utf8' });
  const preview = run(['--dry-run']);
  assert.equal(preview.status, 0, preview.stderr); assert.match(preview.stdout, /Dry run: would update Cachetoast/);
  for (const [file, before] of Object.entries(snapshot)) assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), before);
  const updated = run([]);
  assert.equal(updated.status, 0, updated.stderr); assert.match(updated.stdout, /Cachetoast updated .* \(Codex, Pi\)/);
  assert.equal(fs.existsSync(path.join(root, '.claude')), false);
  assert.equal(fs.readFileSync(path.join(root, runtime), 'utf8'), fs.readFileSync(path.resolve('lib/runtime.mjs'), 'utf8'));
  for (const file of preserved) assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), snapshot[file]);
  const unchanged = run([]);
  assert.equal(unchanged.status, 0, unchanged.stderr); assert.equal(unchanged.stdout, `Cachetoast: up to date in ${fs.realpathSync(root)}.\n`);
  const wrongTarget = run(['--repo', path.join(root, 'nested')]);
  assert.equal(wrongTarget.status, 1); assert.match(wrongTarget.stderr, /No local installation manifest/);
  assert.throws(() => update(root, { providers: ['claude'] }), /use init to add a provider/);
  assert.equal(fs.existsSync(path.join(root, '.claude')), false);
  write(root, '.codex/config.toml', 'model = "custom"\n');
  assert.throws(() => update(root), /changed since install/);
  assert.equal(fs.readFileSync(path.join(root, '.codex/config.toml'), 'utf8'), 'model = "custom"\n');
  assert.throws(() => update(fixture(t)), /run init first/);
});

test('update removes runtime files that older versions installed and this one no longer ships', t => {
  const root = fixture(t);
  install(root, { providers: ['claude'] });
  // An older install recorded lib/claude-hook.mjs before lib/orca-signal.mjs replaced it.
  const obsolete = '.cachetoast/runtime/lib/claude-hook.mjs', data = '// Previous Claude hook helper\n';
  write(root, obsolete, data);
  const manifest = readJson(path.join(root, '.cachetoast/manifest.json'));
  manifest.files[obsolete] = { original: null, installedHash: hash(data) };
  atomicWrite(root, '.cachetoast/manifest.json', manifest);
  const preview = update(root, { dryRun: true });
  assert.deepEqual(preview.changed, [obsolete]);
  assert.equal(fs.readFileSync(path.join(root, obsolete), 'utf8'), data);
  const run = args => spawnSync(process.execPath, [path.resolve('bin/cachetoast.mjs'), 'update', ...args], { cwd: root, encoding: 'utf8' });
  const updated = run([]);
  assert.equal(updated.status, 0, updated.stderr); assert.match(updated.stdout, /Cachetoast updated/);
  assert.equal(fs.existsSync(path.join(root, obsolete)), false);
  assert.ok(fs.existsSync(path.join(root, '.cachetoast/runtime/lib/orca-signal.mjs')));
  assert.equal(Object.hasOwn(readJson(path.join(root, '.cachetoast/manifest.json')).files, obsolete), false);
  assert.match(run([]).stdout, /up to date/);
  uninstall(root);
  assert.deepEqual(fs.readdirSync(root), []);
});
test('generated handoff commands say the handoff runs locally in this worktree', t => {
  const root = fixture(t); install(root, { providers: ['claude', 'codex'] });
  for (const file of ['.claude/commands/cachetoast-handoff.md', '.agents/skills/cachetoast-handoff/SKILL.md']) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(text, /Run the handoff command locally in this worktree's shell/, file);
    assert.match(text, /remote runner or container/, file);
    assert.match(text, /Cachetoast handoffs are local state on this host/, file);
  }
});
const claudeSettings = '.claude/settings.json';
const manifestFile = '.cachetoast/manifest.json';
const thirdPartyHook = { type: 'command', command: 'echo third-party' };
const projectHooks = Object.fromEntries(['PreToolUse', 'SessionStart', 'PostToolUse'].map(event => [event, [{
  hooks: [{ type: 'command', command: `python3 scripts/project_hooks.py ${event}` }]
}]]));
const trackedSettings = JSON.stringify({ hooks: projectHooks }) + '\n';
const git = (cwd, ...args) => {
  const result = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};

test('an old untracked installation can fast-forward to tracked Claude settings and update twice', t => {
  const origin = fixture(t), root = fixture(t);
  git(origin, 'init', '-b', 'main');
  git(origin, 'commit', '--allow-empty', '-m', 'Before shared settings');
  git(root, 'clone', origin, '.');
  install(root, { providers: ['claude'] });
  const manifest = readJson(path.join(root, manifestFile));
  manifest.files[claudeSettings] = { original: null, installedHash: manifest.files[claudeSettings].installedHash };
  const oldInstaller = '.cachetoast/runtime/lib/install.mjs';
  const oldSource = 'throw new Error("Fixture legacy installer: whole-file check");\n';
  write(root, oldInstaller, oldSource);
  manifest.files[oldInstaller].installedHash = hash(oldSource);
  atomicWrite(root, manifestFile, manifest);
  assert.match(git(root, 'status', '--short', '--untracked-files=all'), /\?\? \.claude\/settings\.json/);

  write(origin, claudeSettings, trackedSettings);
  for (const item of ['bin', 'lib', 'LICENSE']) fs.cpSync(path.resolve(item), path.join(origin, item), { recursive: true });
  git(origin, 'add', '.');
  git(origin, 'commit', '-m', 'Share Claude settings and the updated installer');

  git(root, 'fetch', 'origin');
  fs.renameSync(path.join(root, claudeSettings), path.join(root, '.claude/settings.json.cachetoast-backup'));
  git(root, 'merge', '--ff-only', 'origin/main');
  const result = spawnSync(process.execPath, ['bin/cachetoast.mjs', 'update'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const settings = readJson(path.join(root, claudeSettings));
  const { UserPromptSubmit, Stop, ...foreignHooks } = settings.hooks;
  assert.ok(UserPromptSubmit[0].hooks[0].command.includes(cliPath));
  assert.ok(Stop[0].hooks[0].command.includes(cliPath));
  assert.deepEqual(foreignHooks, projectHooks);
  const entry = readJson(path.join(root, manifestFile)).files[claudeSettings];
  assert.equal(entry.original, trackedSettings);
  assert.equal(entry.installedHash, hash(fs.readFileSync(path.join(root, claudeSettings), 'utf8')));
  assert.match(git(root, 'status', '--short'), /^ M \.claude\/settings\.json$/m);
  const second = runCli(root, ['update']);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /up to date/);
  assert.deepEqual(update(root).changed, []);
  uninstall(root);
  assert.equal(fs.readFileSync(path.join(root, claudeSettings), 'utf8'), trackedSettings);
});

test('fresh install over tracked Claude hooks restores the file and retains later hooks', t => {
  for (const edit of ['none', 'format', 'hook']) {
    const root = fixture(t);
    git(root, 'init', '-b', 'main');
    write(root, claudeSettings, trackedSettings);
    git(root, 'add', claudeSettings);
    git(root, 'commit', '-m', 'Share Claude hooks');
    install(root, { providers: ['claude'] });
    const settings = readJson(path.join(root, claudeSettings));
    const { UserPromptSubmit, Stop, ...foreignHooks } = settings.hooks;
    assert.equal(UserPromptSubmit.length, 1);
    assert.equal(Stop.length, 1);
    assert.deepEqual(foreignHooks, projectHooks);
    assert.equal(readJson(path.join(root, manifestFile)).files[claudeSettings].original, trackedSettings);
    if (edit === 'format') write(root, claudeSettings, JSON.stringify(settings));
    if (edit === 'hook') {
      Stop[0].hooks.unshift(thirdPartyHook);
      atomicWrite(root, claudeSettings, settings);
    }
    uninstall(root);
    if (edit === 'hook') assert.deepEqual(readJson(path.join(root, claudeSettings)), {
      hooks: { ...projectHooks, Stop: [{ hooks: [thirdPartyHook] }] }
    });
    else assert.equal(fs.readFileSync(path.join(root, claudeSettings), 'utf8'), trackedSettings);
  }
});

test('update records foreign edits so uninstall keeps them in Claude and Codex', t => {
  const root = fixture(t);
  const paths = [claudeSettings, '.codex/hooks.json'];
  const initial = { hooks: { Stop: [{ matcher: 'example', hooks: [thirdPartyHook] }] } };
  const added = { ...initial, extraSetting: true };
  for (const file of paths) write(root, file, JSON.stringify(initial));
  install(root, { providers: ['claude', 'codex'] });
  for (const file of paths) {
    const settings = readJson(path.join(root, file));
    settings.extraSetting = true;
    // Missing owned hooks can be reinstalled without touching the foreign groups.
    delete settings.hooks.UserPromptSubmit;
    atomicWrite(root, file, settings);
  }
  update(root);
  for (const file of paths) assert.equal(readJson(path.join(root, file)).hooks.UserPromptSubmit.length, 1);
  assert.deepEqual(update(root).changed, []);
  uninstall(root);
  for (const file of paths) assert.deepEqual(readJson(path.join(root, file)), added);
});

test('update migrates a legacy manifest with existing owned hooks and foreign edits', t => {
  const root = fixture(t);
  install(root, { providers: ['claude'] });
  const manifest = readJson(path.join(root, manifestFile));
  manifest.files[claudeSettings] = { original: null, installedHash: manifest.files[claudeSettings].installedHash };
  atomicWrite(root, manifestFile, manifest);
  const settings = readJson(path.join(root, claudeSettings));
  settings.hooks.PostToolUse = [{ hooks: [...settings.hooks.Stop[0].hooks, thirdPartyHook] }];
  settings.env.OTHER_TOOL = 'yes';
  atomicWrite(root, claudeSettings, settings);
  update(root);
  assert.deepEqual(update(root).changed, []);
  uninstall(root);
  assert.deepEqual(readJson(path.join(root, claudeSettings)), {
    hooks: { PostToolUse: [{ hooks: [thirdPartyHook] }] }, env: { OTHER_TOOL: 'yes' }
  });
});

test('uninstall restores the original Claude compaction settings from a legacy manifest', t => {
  for (const refresh of [false, true]) {
    const root = fixture(t);
    const original = {
      autoCompactEnabled: false,
      env: { DISABLE_AUTO_COMPACT: '1', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000', KEEP: 'x' }
    };
    atomicWrite(root, claudeSettings, original);
    install(root, { providers: ['claude'] });
    const manifest = readJson(path.join(root, manifestFile));
    const { original: originalText, installedHash } = manifest.files[claudeSettings];
    manifest.files[claudeSettings] = { original: originalText, installedHash };
    atomicWrite(root, manifestFile, manifest);
    const settings = readJson(path.join(root, claudeSettings));
    const foreign = [{ hooks: [thirdPartyHook] }];
    settings.hooks.SessionStart = foreign;
    atomicWrite(root, claudeSettings, settings);
    if (refresh) update(root);
    assert.deepEqual(uninstall(root).warnings, []);
    assert.deepEqual(readJson(path.join(root, claudeSettings)), { ...original, hooks: { SessionStart: foreign } });
  }
});

test('subtractive uninstall restores recorded Claude values and warns about changed values', t => {
  const root = fixture(t);
  const original = { env: { DISABLE_COMPACT: '1', CLAUDE_CODE_AUTO_COMPACT_WINDOW: null, KEEP: 'yes' }, autoCompactEnabled: false };
  atomicWrite(root, claudeSettings, original);
  install(root, { providers: ['claude'] });
  const settings = readJson(path.join(root, claudeSettings));
  settings.env.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS = '123456';
  atomicWrite(root, claudeSettings, settings);
  assert.throws(() => update(root), /settings\.json changed since install/);
  const result = runCli(root, ['uninstall']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /warning: .*env.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS/);
  original.env.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS = '123456';
  assert.deepEqual(readJson(path.join(root, claudeSettings)), original);
});

test('subtractive uninstall deletes a generated settings file only when no settings remain', t => {
  for (const added of [{}, { other: true }]) {
    const root = fixture(t);
    install(root, { providers: ['claude', 'codex'] });
    for (const file of [claudeSettings, '.codex/hooks.json']) {
      const settings = readJson(path.join(root, file));
      write(root, file, JSON.stringify({ ...settings, ...added }));
    }
    uninstall(root);
    for (const file of [claudeSettings, '.codex/hooks.json']) assert.deepEqual(readJson(path.join(root, file)), Object.keys(added).length ? added : null);
  }
});

test('uninstall and update refuse managed file edits, edited hooks, and invalid JSON', t => {
  for (const file of ['.cachetoast/runtime/lib/runtime.mjs', '.claude/commands/cachetoast-handoff.md', claudeSettings, '.codex/hooks.json']) {
    const root = fixture(t);
    install(root, { providers: ['claude', 'codex'] });
    if (file === claudeSettings) {
      const settings = readJson(path.join(root, file));
      settings.hooks.Stop[0].hooks[0].timeout = 11;
      atomicWrite(root, file, settings);
    } else write(root, file, 'edited');
    assert.throws(() => uninstall(root), /changed since install|JSON/);
    assert.throws(() => update(root), /changed since install|JSON/);
    assert.ok(fs.existsSync(path.join(root, manifestFile)));
  }
});

test('install refuses symlinks', t => {
  const root = fixture(t);
  const other = fixture(t); fs.symlinkSync(root, path.join(other, '.claude'));
  assert.throws(() => install(other), /symlink/);
  const dangling = fixture(t); fs.symlinkSync(path.join(dangling, 'missing'), path.join(dangling, '.claude'));
  assert.throws(() => install(dangling), /symlink/);
});
test('the first prompt after the cache goes cold is held once per idle period; small sessions pass', t => {
  // Claude reports 5m; Codex assumes 30m.
  for (const [provider, ttl, deadline] of [['claude', '5m', 4], ['codex', '30m', 25]]) {
    const root = fixture(t); install(root);
    const transcript_path = transcript(root, provider, 150_000, 0, undefined, '5m');
    hook(root, provider, 'UserPromptSubmit', 0, { prompt: 'Build a parser; preserve files', transcript_path });
    hook(root, provider, 'Stop', 0, { last_assistant_message: 'Parser added. Still need tests.', transcript_path });
    const D = deadline * 60_000;
    const out = hook(root, provider, 'UserPromptSubmit', D, { prompt: 'Add unicode support', transcript_path });
    assert.equal(out.decision, 'block');
    if (provider === 'codex') assert.equal(out.systemMessage, out.reason.split('\n\nYour held prompt:')[0]); else assert.equal(out.systemMessage, undefined);
    assert.match(out.reason, /held this prompt/); assert.match(out.reason, /\n\nYour held prompt:\nAdd unicode support$/);
    assert.match(out.reason, new RegExp(`~150k-token session has been idle ${deadline} min with a ${ttl} cache TTL`));
    const key = keyFor(provider, 's1'), handoff = fs.readFileSync(path.join(root, `.cachetoast/handoffs/${key}.md`), 'utf8');
    assert.ok(out.reason.includes(provider === 'claude' ? `run:\n /cachetoast-handoff ${key}\n` : `send:\n $cachetoast-handoff ${key}\n`));
    assert.match(handoff, /Add unicode support/); assert.match(handoff, /Still need tests/);
    assert.equal(runCli(root, ['handoff', '--key', key]).stdout, handoff);
    // A fresh session doesn't know the old key: --provider prints that agent's most recent handoff.
    assert.equal(runCli(root, ['handoff', '--provider', provider]).stdout, handoff);
    if (provider === 'claude') {
      // Older state records hold time without a receipt hash.
      const state = readJson(path.join(root, statePath(key)));
      delete state.heldReceiptHash;
      atomicWrite(root, statePath(key), state);
    }
    // Sending it again goes through, even much later; so does the next prompt.
    assert.deepEqual(hook(root, provider, 'UserPromptSubmit', 2 * D, { prompt: 'Add unicode support', transcript_path }), {});
    assert.deepEqual(hook(root, provider, 'UserPromptSubmit', 2 * D + 1000, { prompt: 'Right away', transcript_path }), {});
    // A new idle period holds again, including sessions over the compaction cap.
    transcript(root, provider, 692_000);
    hook(root, provider, 'Stop', 2 * D + 2000, { transcript_path });
    assert.equal(hook(root, provider, 'UserPromptSubmit', 3 * D + 2000, { prompt: 'Idle again', transcript_path }).decision, 'block');
    const small = fixture(t); install(small);
    const smallPath = transcript(small, provider, 12_000);
    hook(small, provider, 'Stop', 0, { transcript_path: smallPath });
    assert.deepEqual(hook(small, provider, 'UserPromptSubmit', 3_600_000, { prompt: 'Continue', transcript_path: smallPath }), {});
  }
});
const orcaDispatch = `You are working inside Orca, a multi-agent IDE. You are a dispatched worker.
Your Orca session ID is: orca_session_id:00000000-0000-0000-0000-000000000001
orca orchestration send --type worker_done --task-id task_123abc --dispatch-id ctx_456def
=== TASK ===
Continue the parser task.`;
const orcaDispatchLead = 'Please carry out this task from my Orca coordinator by following the brief I pasted below.';
const orcaBriefPointer = 'You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running `orca orchestration brief --dispatch ctx_456def`, then follow it.';
const orcaMail = '──── From: WORKER (dispatch:ctx_456def) (worker_done) ────\nSubject: Parser complete\n[Agent mail. Status never wakes.]';
const orcaMailPointer = 'You have 1 orchestration message (msg_123abc). Run `orca orchestration check --terminal pane-123`.';
const orcaEnv = {
  ORCA_TERMINAL_HANDLE: 'structworker-123',
  ORCA_AGENT_SESSION_ID: '00000000-0000-0000-0000-000000000001', ORCA_CLI_COMMAND: '/synthetic/orca'
};
function coldSession(t, provider, prompt = orcaDispatch) {
  const root = fixture(t);
  install(root, { providers: [provider] });
  const input = {
    session_id: 's1', cwd: root, hook_event_name: 'UserPromptSubmit', prompt,
    transcript_path: transcript(root, provider, 150_000, 1000, undefined, '5m')
  };
  return { root, input, state: () => readJson(path.join(root, statePath(keyFor(provider, 's1')))) };
}
const coldClaude = (t, prompt) => coldSession(t, 'claude', prompt);

function assertOrcaReceipt(receipt, prompt) {
  const pending = `User’s pending continuation request:\n${prompt}`;
  assert.ok(receipt.includes(pending));
  const note = receipt.slice(0, receipt.indexOf(pending));
  assert.match(note, /prompt held by Cachetoast/);
  assert.match(note, /completion command in the held prompt is history from the predecessor/);
  assert.match(note, /task and dispatch IDs from your own dispatch/);
  return note;
}

test('Claude blocks a cold Orca dispatch after publishing and signalling its receipt', t => {
  const { root, input, state } = coldClaude(t);
  const signals = [];
  const sendOrca = message => {
    signals.push(message);
    const key = state().heldReceiptKey;
    assertOrcaReceipt(fs.readFileSync(path.join(root, '.cachetoast/handoffs', key + '.md'), 'utf8'), input.prompt);
    return true;
  };
  const out = handleHook(root, 'claude', input, { now: 360_000, env: orcaEnv, sendOrca });
  const { heldReceiptKey: key, lastActivity, activityId, pendingNotice } = state();
  assertOrcaReceipt(runCli(root, ['handoff', '--key', key]).stdout, input.prompt);
  assertOrcaReceipt(handoffFor(root, 'claude', input.session_id), input.prompt);
  assert.deepEqual(state().orcaDispatch, { taskId: 'task_123abc', dispatchId: 'ctx_456def' });
  assert.deepEqual(Object.keys(out), ['decision', 'reason']);
  assert.equal(out.decision, 'block');
  assert.equal(signals.length, 1);
  assert.deepEqual(signals[0].args, [
    'orchestration', 'send', '--from', `orca_session_id:${orcaEnv.ORCA_AGENT_SESSION_ID}`,
    '--type', 'escalation', '--subject', 'Blocked: Cachetoast handoff due', '--body-file', '-', '--json',
    '--task-id', 'task_123abc', '--dispatch-id', 'ctx_456def'
  ]);
  for (const piece of [root, key, `/cachetoast-handoff ${key}`, 'session ID: s1', orcaEnv.ORCA_TERMINAL_HANDLE,
    'task_123abc', 'ctx_456def', 'This session did not run the prompt', `Blocked prompt:\n${input.prompt}`]) {
    assert.ok(signals[0].body.includes(piece), piece);
  }
  assert.equal(lastActivity, 1000);
  assert.equal(activityId, 1);
  assert.equal(pendingNotice, undefined);
});

test('Claude delivers with a notice when the Orca signal is unconfirmed', t => {
  for (const [sendOrca, notice] of [
    [() => false, 'the CLI did not return a successful receipt'],
    [() => { throw new Error('CLI error'); }, 'the CLI could not complete the send'],
    [() => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); }, 'the CLI timed out']
  ]) {
    const { root, input, state } = coldClaude(t);
    const out = handleHook(root, 'claude', input, { now: 360_000, env: orcaEnv, sendOrca });
    assert.equal(out.decision, undefined);
    assert.match(out.hookSpecificOutput.additionalContext, /Cachetoast let this prompt continue/);
    assert.ok(out.hookSpecificOutput.additionalContext.includes(notice));
    assertOrcaReceipt(runCli(root, ['handoff', '--key', state().retiredReceipts[0].key]).stdout, input.prompt);
    assert.deepEqual(state().orcaDispatch, { taskId: 'task_123abc', dispatchId: 'ctx_456def' });
    assert.equal(state().lastActivity, 360_000);
  }
});

test('Claude keeps distinct Orca receipts and their recovery commands in the same cold period', t => {
  const { root, input, state } = coldClaude(t);
  const keys = [], signals = [];
  const sendOrca = message => { signals.push(message); return true; };
  const check = 'orca-dev orchestration check --run run_123 --terminal dispatch:ctx_789abc';
  const outstanding = `You have 1 new orchestration message after delivery delivery_123, which you have not acknowledged. If you no longer have it, run \`${check}\` to see it again; once it is handled, run \`${check} --ack delivery_123\`, then \`${check}\` for the new mail.`;
  const structured = orcaMail.replace('ctx_456def', 'ctx_789def');
  const sameDispatchCheck = check.replace('ctx_789abc', 'ctx_456def');
  const sameDispatchMail = outstanding.replaceAll(check, sameDispatchCheck);
  const prompts = [orcaDispatch, orcaMailPointer, structured, orcaBriefPointer, outstanding, sameDispatchMail];
  const dispatchIds = ['ctx_456def', 'ctx_456def', 'ctx_456def', 'ctx_456def', 'ctx_789abc', 'ctx_456def'];
  const commandLines = [
    ['Old task ID: task_123abc'],
    ['Old task ID: task_123abc', 'Check command: orca orchestration check --terminal pane-123'],
    ['Old task ID: task_123abc'],
    ['Brief pointer: orca orchestration brief --dispatch ctx_456def'],
    [`Check command: ${check}`],
    ['Old task ID: task_123abc', `Check command: ${sameDispatchCheck}`]
  ];
  for (const [index, prompt] of prompts.entries()) {
    // A recognized structured mail prompt only needs the Orca channel marker.
    const env = { ...orcaEnv, CLAUDE_CODE_SESSION_ATTENDED: '1' };
    assert.equal(handleHook(root, 'claude', { ...input, prompt }, { now: 360_000 + index, env, sendOrca }).decision, 'block');
    keys.push(state().heldReceiptKey);
    assert.deepEqual(state().orcaDispatch, { taskId: 'task_123abc', dispatchId: 'ctx_456def' });
  }
  assert.equal(new Set(keys).size, prompts.length);
  assert.equal(signals.length, prompts.length);
  for (const [index, key] of keys.entries()) {
    assert.ok(signals[index].body.endsWith(prompts[index]));
    const receipt = runCli(root, ['handoff', '--key', key]).stdout;
    const note = assertOrcaReceipt(receipt, prompts[index]);
    const dispatchId = dispatchIds[index];
    for (const body of [note, signals[index].body.split('Blocked prompt:')[0]]) {
      assert.doesNotMatch(body, /ctx_789def/);
      if (index === 4) assert.doesNotMatch(body, /Old task ID:/);
      const cli = index >= 4 ? 'orca-dev' : 'orca';
      for (const line of [
        `Old dispatch ID: ${dispatchId}`, `Old dispatch mailbox: dispatch:${dispatchId}`,
        `${cli} orchestration inbox --terminal dispatch:${dispatchId} --full`, ...commandLines[index]
      ]) assert.ok(body.includes(line), line);
    }
    if (index) {
      const earlier = `Earlier handoff keys in this idle period: ${keys.slice(0, index).join(', ')}`;
      assert.ok(signals[index].body.includes(earlier));
      assert.ok(receipt.includes(earlier));
    }
  }
  assert.equal(state().lastActivity, 1000);
});

test('Claude deduplicates confirmed Orca mail IDs until normal activity ends the hold', t => {
  const { root, input, state } = coldClaude(t);
  const bodies = [];
  const sendOrca = ({ body }) => { bodies.push(body); return true; };
  let now = 360_000;
  const submit = prompt => handleHook(root, 'claude', { ...input, prompt }, { now: now++, env: orcaEnv, sendOrca });
  const secondMail = orcaMailPointer.replace('msg_123abc', 'msg_456def');
  const batch = 'You have 2 orchestration messages (msg_456def, msg_123abc). Run `orca orchestration check`.';
  const check = 'orca orchestration check --terminal dispatch:ctx_456def';
  const overlap = `You have 2 new orchestration messages (msg_456def, msg_789abc) after delivery delivery_123, which you have not acknowledged. If you no longer have it, run \`${check}\` to see it again; once it is handled, run \`${check} --ack delivery_123\`, then \`${check}\` for the new mail.`;

  assert.equal(submit(orcaDispatch).decision, 'block');
  const dispatchKey = state().heldReceiptKey;
  assert.ok(submit(`${orcaDispatchLead}\n<pasted_content>\n${orcaDispatch}\n</pasted_content>`).reason.includes(dispatchKey));
  const keys = [orcaMailPointer, secondMail].map(prompt => {
    assert.equal(submit(prompt).decision, 'block');
    return state().heldReceiptKey;
  });
  assert.notEqual(keys[0], keys[1]);
  for (let i = 0; i < 2; i++) {
    assert.ok(submit(orcaMailPointer).reason.includes(keys[0]));
    assert.ok(submit(secondMail).reason.includes(keys[1]));
  }
  assert.ok(submit(batch).reason.includes(keys[1]));
  assert.equal(bodies.length, 3);
  assert.equal(submit(overlap).decision, 'block');
  const overlapKey = state().heldReceiptKey;
  assert.ok(submit(overlap).reason.includes(overlapKey));
  assert.equal(bodies.length, 4);
  assert.ok(runCli(root, ['handoff', '--key', overlapKey]).stdout.includes(overlap));
  const expectedFiles = [dispatchKey, ...keys, overlapKey].map(key => `${key}.md`).sort();
  assert.deepEqual(fs.readdirSync(path.join(root, '.cachetoast/handoffs')).sort(), expectedFiles);

  handleHook(root, 'claude', { ...input, hook_event_name: 'Stop' }, { now, env: orcaEnv });
  now += 360_000;
  assert.equal(submit(orcaMailPointer).decision, 'block');
  assert.equal(bodies.length, 5);
  assert.notEqual(state().heldReceiptKey, keys[0]);
});

test('Claude uses structured Orca reply IDs and retains mail without IDs', t => {
  const { root, input, state } = coldClaude(t);
  let sends = 0, now = 360_000;
  const sendOrca = () => { sends++; return true; };
  const submit = prompt => handleHook(root, 'claude', { ...input, prompt }, { now: now++, env: orcaEnv, sendOrca });
  const footer = '[Agent mail. Status never wakes.]';
  const entry = (subject, id) => orcaMail.replace('Parser complete', subject).replace(footer,
    id ? `[Reply: orca orchestration reply --id ${id} --body '...']\n────────────────` : '────────────────');
  const first = entry('First message', 'msg_123abc');
  const second = entry('Second message', 'msg_456def');
  const batch = (a, b) => `[Orca: 2 messages, oldest first; a later message from the same sender may supersede an earlier one.]\n${a}\n${b}\n${footer}`;
  assert.equal(submit(orcaDispatch).decision, 'block');
  assert.equal(submit(`${first}\n${footer}`).decision, 'block');
  assert.equal(submit(batch(first, second)).decision, 'block');
  const batchKey = state().heldReceiptKey;
  assert.ok(submit(batch(second, first)).reason.includes(batchKey));
  assert.equal(sends, 3);
  for (const subject of ['Third message', 'Fourth message']) {
    assert.equal(submit(batch(second, entry(subject))).decision, 'block');
    assert.ok(runCli(root, ['handoff', '--key', state().heldReceiptKey]).stdout.includes(subject));
  }
  assert.equal(sends, 5);
});

test('Claude reuses an interrupted Orca receipt only after confirmation', t => {
  for (const confirmed of [true, false]) {
    const { root, input, state } = coldClaude(t, orcaMailPointer);
    assert.throws(() => handleHook(root, 'claude', input, {
      now: 360_000, env: orcaEnv, sendOrca: () => confirmed, presentHold: () => { throw new Error('interrupted'); }
    }), /interrupted/);
    const savedKey = state().heldReceiptKey;
    const prompt = input.prompt.replace('--terminal pane-123', '--terminal dispatch:ctx_456def');
    const bodies = [];
    const out = handleHook(root, 'claude', { ...input, prompt }, {
      now: 361_000, env: orcaEnv, sendOrca: ({ body }) => { bodies.push(body); return true; }
    });
    assert.equal(out.decision, 'block');
    assert.ok(out.reason.includes(savedKey));
    assert.deepEqual(bodies.map(body => body.split('Blocked prompt:\n')[1]), confirmed ? [] : [input.prompt]);
    assert.equal(state().heldReceiptKey, savedKey);
    assert.equal(state().pendingNotice, undefined);
  }
});

test('Claude retains a warm Orca dispatch for bare mail reminders and replaces it on a new dispatch', t => {
  const { root, input, state } = coldClaude(t);
  const signals = [];
  const env = { ...orcaEnv, CLAUDE_CODE_SESSION_ATTENDED: '1' };
  const sendOrca = ({ body }) => { signals.push(body); return true; };
  const mail = 'You have 1 orchestration message. Run `orca orchestration check`.';
  const submit = (prompt, now) => handleHook(root, 'claude', { ...input, prompt }, { now, env, sendOrca });
  for (const [i, taskId, dispatchId] of [[0, 'task_123abc', 'ctx_456def'], [1, 'task_789abc', 'ctx_012def']]) {
    const now = 2000 + i * 360_000;
    const dispatch = orcaDispatch.replace('task_123abc', taskId).replace('ctx_456def', dispatchId);
    assert.deepEqual(submit(dispatch, now), {});
    handleHook(root, 'claude', { ...input, hook_event_name: 'Stop' }, { now: now + 1, env });
    assert.deepEqual(state().orcaDispatch, { taskId, dispatchId });
    assert.equal(submit(mail, now + 350_000).decision, 'block');
    const note = assertOrcaReceipt(runCli(root, ['handoff', '--key', state().heldReceiptKey]).stdout, mail);
    for (const body of [note, signals[i]]) {
      assert.ok(body.includes(`Old dispatch mailbox: dispatch:${dispatchId}`));
      assert.ok(body.includes(`Inbox command: orca orchestration inbox --terminal dispatch:${dispatchId} --full`));
      assert.ok(body.includes('Check command: orca orchestration check'));
    }
    handleHook(root, 'claude', { ...input, hook_event_name: 'Stop' }, { now: now + 350_001, env });
  }
  assert.equal(signals.length, 2);
});

test('Claude records a warm Orca brief pointer only with an Orca marker', t => {
  const { root, input, state } = coldClaude(t);
  const unattended = { CLAUDE_CODE_SESSION_ATTENDED: '0' };
  assert.deepEqual(handleHook(root, 'claude', input, { now: 2000, env: unattended }), {});
  assert.equal(state().orcaDispatch, undefined);
  const brief = { ...input, prompt: orcaBriefPointer };
  assert.deepEqual(handleHook(root, 'claude', brief, { now: 2001, env: unattended }), {});
  assert.equal(state().orcaDispatch, undefined);
  assert.deepEqual(handleHook(root, 'claude', brief, { now: 2002, env: { ORCA_STRUCTURED_SESSION: '1' } }), {});
  assert.deepEqual(state().orcaDispatch, { dispatchId: 'ctx_456def' });
});

test('unattended Claude runs a cold dispatch even when the coordinator could confirm a hold', t => {
  const { root, input, state } = coldClaude(t);
  const env = { ...orcaEnv, CLAUDE_CODE_SESSION_ATTENDED: '0' };
  let sends = 0;
  const out = handleHook(root, 'claude', input, { now: 360_000, env, sendOrca: () => { sends++; return true; } });
  assert.equal(out.decision, undefined);
  assert.match(out.hookSpecificOutput.additionalContext, /did not hold this prompt/);
  assert.equal(sends, 0);
  assert.equal(state().lastActivity, 360_000);
});

test('Claude recovers an interrupted Orca signal before processing a different prompt', t => {
  const { root, input, state } = coldClaude(t);
  // Interrupt local presentation, leaving the same persistent state as a crash before sending.
  assert.throws(() => handleHook(root, 'claude', input, {
    now: 360_000, env: orcaEnv, sendOrca: () => false, presentHold: () => { throw new Error('interrupted'); }
  }), /interrupted/);
  const savedKey = state().heldReceiptKey;
  const signals = [];
  const out = handleHook(root, 'claude', { ...input, prompt: orcaMail }, {
    now: 361_000, env: orcaEnv, sendOrca: message => { signals.push(message.body); return true; }
  });
  assert.equal(out.decision, 'block');
  assert.equal(signals.length, 2);
  assert.ok(signals[0].includes(savedKey));
  assert.ok(signals[0].endsWith(orcaDispatch));
  assert.ok(signals[1].endsWith(orcaMail));
  assert.ok(runCli(root, ['handoff', '--key', savedKey]).stdout.includes(orcaDispatch));
  assert.equal(state().lastActivity, 1000);
});

for (const provider of ['claude', 'codex']) test(`${provider} hook CLI blocks after a fake Orca executable confirms stdin delivery`, t => {
  const { root, input, state } = coldSession(t, provider);
  const fake = path.join(root, 'fake orca');
  write(root, 'fake orca', `#!/bin/sh
printf '%s\\n' "$@" > argv.txt
while IFS= read -r line; do printf '%s\\n' "$line"; done > body.txt
printf '%s' "$line" >> body.txt
printf '%s\\n' '{"ok":true,"messageId":"msg_fake"}'
`);
  fs.chmodSync(fake, 0o700);
  const out = spawnSync(process.execPath, [path.join(root, cliPath), 'hook', '--provider', provider], {
    cwd: root, input: JSON.stringify(input), encoding: 'utf8', timeout: 10_000,
    env: { ...process.env, ...orcaEnv, ORCA_CLI_COMMAND: fake }
  });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(JSON.parse(out.stdout).decision, 'block', out.stdout);
  assert.match(fs.readFileSync(path.join(root, 'argv.txt'), 'utf8'), /--body-file\n-\n--json\n--task-id\ntask_123abc\n--dispatch-id\nctx_456def/);
  const body = fs.readFileSync(path.join(root, 'body.txt'), 'utf8');
  const prefix = provider === 'claude' ? '/' : '$';
  assert.ok(body.includes(`${prefix}cachetoast-handoff ${state().heldReceiptKey}`));
  assert.ok(body.endsWith(orcaDispatch));
});

test('Claude hook CLI delivers when the Orca executable exceeds its signal timeout', t => {
  const { root, input } = coldClaude(t);
  const fake = path.join(root, 'fake orca');
  write(root, 'fake orca', '#!/bin/sh\nexec sleep 30\n');
  fs.chmodSync(fake, 0o700);
  const out = spawnSync(process.execPath, [path.join(root, cliPath), 'hook', '--provider', 'claude'], {
    cwd: root, input: JSON.stringify(input), encoding: 'utf8', timeout: 10_000,
    env: { ...process.env, ...orcaEnv, ORCA_CLI_COMMAND: fake }
  });
  assert.equal(out.status, 0, out.stderr);
  const result = JSON.parse(out.stdout);
  assert.equal(result.decision, undefined);
  assert.match(result.hookSpecificOutput.additionalContext, /Cachetoast let this prompt continue/);
  assert.match(result.hookSpecificOutput.additionalContext, /Cachetoast could not confirm the Orca escalation: the CLI timed out/);
});

test('Codex blocks a cold Orca dispatch and mail pointer after confirmation', t => {
  const dispatch = `${orcaDispatchLead}\n<pasted_content id="1">\n${orcaDispatch}\n</pasted_content>`;
  const { root, input, state } = coldSession(t, 'codex', dispatch);
  const env = { ...orcaEnv, CLAUDE_CODE_SESSION_ATTENDED: undefined };
  const signals = [];
  const sendOrca = message => { signals.push(message); return true; };
  const now = 1_900_000;
  const out = handleHook(root, 'codex', input, { now, env, sendOrca });
  const key = state().heldReceiptKey;
  assert.equal(out.decision, 'block');
  assert.match(key, /^codex-/);
  assert.ok(signals[0].body.includes(`$cachetoast-handoff ${key}`));
  assert.ok(signals[0].body.includes('Codex session ID: s1'));
  assert.ok(signals[0].body.includes('parked for handoff'));
  assert.ok(signals[0].body.endsWith(dispatch));
  assert.deepEqual(signals[0].args.slice(-4), ['--task-id', 'task_123abc', '--dispatch-id', 'ctx_456def']);
  const pointer = handleHook(root, 'codex', { ...input, prompt: orcaMailPointer }, { now: now + 1, env, sendOrca });
  assert.equal(pointer.decision, 'block');
  assert.ok(signals[1].body.endsWith(orcaMailPointer));
  assert.ok(signals[1].body.includes(key));
  assert.equal(state().lastActivity, 1000);
  const status = JSON.parse(runCli(root, ['status']).stdout).sessions[0];
  assert.equal(status.heldReceiptKey, state().heldReceiptKey);
  const typed = handleHook(root, 'codex', { ...input, prompt: 'Continue here.' }, { now: now + 2, env, sendOrca });
  assert.equal(typed.decision, undefined);
  assert.equal(signals.length, 2);
});

test('Codex delivers Orca prompts and reports an unavailable or failed escalation', t => {
  for (const [prompt, env, errorText] of [
    [orcaDispatch, orcaEnv, 'the CLI exited with status 3'],
    [orcaMailPointer, orcaEnv, 'the CLI exited with status 3'],
    [orcaMailPointer, { ORCA_STRUCTURED_SESSION: '1' }, 'Orca CLI command or agent session ID is unavailable']
  ]) {
    const { root, input, state } = coldSession(t, 'codex', prompt);
    let sends = 0;
    const sendOrca = () => { sends++; throw Object.assign(new Error('synthetic exit'), { status: 3 }); };
    const out = handleHook(root, 'codex', input, { now: 1_900_000, env, sendOrca });
    assert.equal(out.decision, undefined);
    assert.ok(out.hookSpecificOutput.additionalContext.includes(`Cachetoast could not confirm the Orca escalation: ${errorText}`));
    assert.match(out.hookSpecificOutput.additionalContext, /\$cachetoast-handoff codex-/);
    assert.equal(state().orcaSignalError, errorText);
    assert.equal(sends, Number(Boolean(env.ORCA_CLI_COMMAND)));
    const key = state().retiredReceipts?.[0]?.key ?? keyFor('codex', input.session_id);
    const note = assertOrcaReceipt(runCli(root, ['handoff', '--key', key]).stdout, prompt);
    if (!sends) {
      assert.match(note, /Check command: orca orchestration check --terminal pane-123/);
      assert.doesNotMatch(note, /Old dispatch mailbox/);
    }
    assert.equal(JSON.parse(runCli(root, ['status']).stdout).sessions[0].orcaSignalError, errorText);
  }
});

test('healthy activity clears a stale Orca signal error and prunes retired receipts after retention', t => {
  const { root, input, state } = coldClaude(t);
  let confirm = true;
  const sendOrca = () => { if (confirm) return true; throw Object.assign(new Error('synthetic exit'), { status: 3 }); };
  const now = 360_000;
  assert.equal(handleHook(root, 'claude', input, { now, env: orcaEnv, sendOrca }).decision, 'block');
  assert.equal(handleHook(root, 'claude', { ...input, prompt: orcaMail }, { now: now + 1, env: orcaEnv, sendOrca }).decision, 'block');
  confirm = false;
  const delivered = handleHook(root, 'claude', { ...input, prompt: orcaBriefPointer }, { now: now + 2, env: orcaEnv, sendOrca });
  assert.equal(delivered.decision, undefined);
  // The delivered prompt ends the hold: its keys retire at once, and its own signal failure stays visible.
  const held = state(), keys = held.retiredReceipts.map(r => r.key);
  assert.equal(keys.length, 3);
  assert.equal(held.heldReceiptKey, undefined);
  assert.equal(held.earlierReceiptKeys, undefined);
  assert.equal(held.orcaSignalError, 'the CLI exited with status 3');
  const receipt = key => path.join(root, `.cachetoast/handoffs/${key}.md`);
  // The session's own-key handoff serves handoff --provider and is never pruned.
  const own = keyFor('claude', 's1');
  write(root, `.cachetoast/handoffs/${own}.md`, 'Own handoff\n');
  handleHook(root, 'claude', { ...input, hook_event_name: 'Stop' }, { now: now + 3 });
  const status = () => JSON.parse(runCli(root, ['status']).stdout).sessions[0];
  for (const field of ['orcaSignalError', 'heldReceiptKey']) assert.equal(status()[field], undefined, field);
  assert.equal(state().earlierReceiptKeys, undefined);
  assert.deepEqual(state().retiredReceipts.map(r => r.key).sort(), [...keys].sort());
  // A coordinator can still load each receipt during retention.
  for (const key of keys) assert.ok(runCli(root, ['handoff', '--key', key]).stdout.includes('Continue work in'), key);
  // Retention counts from the delivered prompt that ended the hold.
  handleHook(root, 'claude', { ...input, hook_event_name: 'Stop' }, { now: now + 2 + RECEIPT_RETENTION_MS - 1 });
  for (const key of keys) assert.ok(fs.existsSync(receipt(key)), key);
  handleHook(root, 'claude', { ...input, hook_event_name: 'Stop' }, { now: now + 2 + RECEIPT_RETENTION_MS });
  for (const key of keys) assert.equal(fs.existsSync(receipt(key)), false, key);
  assert.equal(state().retiredReceipts, undefined);
  assert.equal(fs.readFileSync(receipt(own), 'utf8'), 'Own handoff\n');
  assert.deepEqual(JSON.parse(runCli(root, ['status']).stdout).handoffs, [own]);
});

test('a hold that the next cold prompt replaces before any Stop still has its receipts pruned', t => {
  const { root, input, state } = coldClaude(t);
  let confirm = true;
  const sendOrca = () => { if (confirm) return true; throw Object.assign(new Error('synthetic exit'), { status: 3 }); };
  const now = 360_000;
  assert.equal(handleHook(root, 'claude', input, { now, env: orcaEnv, sendOrca }).decision, 'block');
  const first = state().heldReceiptKey;
  // A typed prompt runs, then the turn is interrupted: no Stop fires before the cache goes cold again.
  assert.equal(handleHook(root, 'claude', { ...input, prompt: 'Continue here.' }, { now: now + 1, env: orcaEnv, sendOrca }).decision, undefined);
  assert.equal(state().heldReceiptKey, undefined);
  assert.deepEqual(state().retiredReceipts.map(r => r.key), [first]);
  const later = now + 1 + 600_000;
  assert.equal(handleHook(root, 'claude', input, { now: later, env: orcaEnv, sendOrca }).decision, 'block');
  const second = state().heldReceiptKey;
  assert.notEqual(second, first);
  assert.deepEqual(state().retiredReceipts.map(r => r.key), [first]);
  handleHook(root, 'claude', { ...input, hook_event_name: 'Stop' }, { now: later + 1 });
  handleHook(root, 'claude', { ...input, hook_event_name: 'Stop' }, { now: later + 1 + RECEIPT_RETENTION_MS });
  for (const key of [first, second]) assert.equal(fs.existsSync(path.join(root, `.cachetoast/handoffs/${key}.md`)), false, key);
  assert.equal(state().retiredReceipts, undefined);
});

test('a new hold retires receipt keys that an older version left on an ended hold', t => {
  const { root, input, state } = coldClaude(t);
  const now = 360_000, sendOrca = () => true;
  assert.equal(handleHook(root, 'claude', input, { now, env: orcaEnv, sendOrca }).decision, 'block');
  const old = state().heldReceiptKey;
  // Before this fix, a typed resume ended the hold but kept its keys; no Stop followed.
  const file = path.join(root, statePath(keyFor('claude', 's1')));
  const legacy = readJson(file);
  Object.assign(legacy, { holdCycleEnded: true, lastActivity: now + 1, activityId: legacy.activityId + 1, earlierReceiptKeys: [] });
  delete legacy.retiredReceipts;
  atomicWrite(root, statePath(keyFor('claude', 's1')), legacy);
  const later = now + 1 + 600_000;
  assert.equal(handleHook(root, 'claude', input, { now: later, env: orcaEnv, sendOrca }).decision, 'block');
  const fresh = state().heldReceiptKey;
  assert.notEqual(fresh, old);
  assert.deepEqual(state().retiredReceipts.map(r => r.key), [old]);
  handleHook(root, 'claude', { ...input, hook_event_name: 'Stop' }, { now: later + 1 });
  handleHook(root, 'claude', { ...input, hook_event_name: 'Stop' }, { now: later + 1 + RECEIPT_RETENTION_MS });
  for (const key of [old, fresh]) assert.equal(fs.existsSync(path.join(root, `.cachetoast/handoffs/${key}.md`)), false, key);
  assert.deepEqual(JSON.parse(runCli(root, ['status']).stdout).handoffs, []);
});

test('a receipt that cannot be deleted stays retired and status reports it without blocking', { skip: process.getuid?.() === 0 && 'root ignores directory permissions' }, t => {
  const { root, input, state } = coldClaude(t);
  const now = 360_000;
  assert.equal(handleHook(root, 'claude', input, { now, env: orcaEnv, sendOrca: () => true }).decision, 'block');
  const key = state().heldReceiptKey, dir = path.join(root, '.cachetoast/handoffs');
  handleHook(root, 'claude', { ...input, hook_event_name: 'Stop' }, { now: now + 1 });
  fs.chmodSync(dir, 0o500);
  try {
    assert.deepEqual(handleHook(root, 'claude', { ...input, hook_event_name: 'Stop' }, { now: now + 1 + RECEIPT_RETENTION_MS }), {});
    assert.ok(fs.existsSync(path.join(dir, `${key}.md`)));
    assert.deepEqual(state().retiredReceipts.map(r => r.key), [key]);
    assert.match(JSON.parse(runCli(root, ['status']).stdout).sessions[0].receiptCleanupError, new RegExp(`${key}: EACCES`));
  } finally { fs.chmodSync(dir, 0o700); }
  handleHook(root, 'claude', { ...input, hook_event_name: 'Stop' }, { now: now + 2 + RECEIPT_RETENTION_MS });
  assert.equal(fs.existsSync(path.join(dir, `${key}.md`)), false);
  assert.equal(JSON.parse(runCli(root, ['status']).stdout).sessions[0].receiptCleanupError, undefined);
});

test('Codex keeps an interactive hold in an Orca pane', t => {
  const { root, input } = coldSession(t, 'codex', 'Continue the parser task.');
  let sends = 0;
  const sendOrca = () => { sends++; return true; };
  const out = handleHook(root, 'codex', input, { now: 1_900_000, env: orcaEnv, sendOrca });
  assert.equal(out.decision, 'block');
  assert.ok(out.reason.endsWith(input.prompt));
  assert.match(out.systemMessage, /Send it again to continue/);
  assert.equal(sends, 0);
});

test('Claude bounds the Orca body and preserves the full prompt in the receipt', t => {
  const prompt = orcaDispatch + '\n' + '🚀'.repeat(9000);
  const { root, input, state } = coldClaude(t, prompt);
  let body;
  const out = handleHook(root, 'claude', input, {
    now: 360_000, env: orcaEnv, sendOrca: message => { body = message.body; return true; }
  });
  assert.equal(out.decision, 'block');
  assert.ok(Buffer.byteLength(body) <= 16 * 1024);
  assert.match(body, /Blocked prompt cut in this message/);
  assert.ok(runCli(root, ['handoff', '--key', state().heldReceiptKey]).stdout.includes(prompt));
});

test('Claude delivers Orca terminal dispatches and brief pointers after paste expansion', t => {
  const root = fixture(t);
  install(root, { providers: ['claude'] });
  const transcript_path = transcript(root, 'claude', 150_000, 1000, undefined, '5m');
  const env = { ORCA_TERMINAL_HANDLE: 'pane-123', CLAUDE_CODE_SESSION_ATTENDED: '1' };
  const formats = {
    expanded: `${orcaDispatchLead} ${orcaDispatch}`,
    marked: `${orcaDispatchLead}\n<pasted_content id="1">\n${orcaDispatch}\n</pasted_content>`,
    brief: orcaBriefPointer,
    markedBrief: `<pasted_content id="2">\n${orcaBriefPointer}\n</pasted_content>`
  };
  for (const [session_id, prompt] of Object.entries(formats)) {
    const out = handleHook(root, 'claude', { session_id, hook_event_name: 'UserPromptSubmit', transcript_path, prompt }, { now: 360_000, env });
    assert.equal(out.decision, undefined, session_id);
    assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit', session_id);
    assert.match(out.hookSpecificOutput.additionalContext, /Cachetoast let this prompt continue/, session_id);
    const receipt = runCli(root, ['handoff', '--key', keyFor('claude', session_id)]);
    assert.equal(receipt.status, 0, receipt.stderr);
    assert.ok(receipt.stdout.includes(prompt), session_id);
  }
});

test('Claude delivers Orca dispatches with one model-visible handoff notice per idle period', t => {
  const root = fixture(t);
  install(root, { providers: ['claude'] });
  const key = keyFor('claude', 's1');
  const input = {
    session_id: 's1', hook_event_name: 'UserPromptSubmit',
    transcript_path: transcript(root, 'claude', 150_000, 1000, undefined, '5m'),
    prompt: orcaDispatch
  };
  const env = { ORCA_TERMINAL_HANDLE: 'pane-123', CLAUDE_CODE_SESSION_ATTENDED: '1' };
  const now = 360_000;
  const out = handleHook(root, 'claude', input, { now, env });
  assert.equal(out.decision, undefined);
  assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(out.hookSpecificOutput.additionalContext, /Cachetoast let this prompt continue/);
  assert.ok(out.hookSpecificOutput.additionalContext.includes(`/cachetoast-handoff ${key}`));
  const receipt = runCli(root, ['handoff', '--key', key]);
  assert.equal(receipt.status, 0, receipt.stderr);
  assert.ok(receipt.stdout.includes(orcaDispatch));
  const state = readJson(path.join(root, statePath(key)));
  assert.equal(state.lastActivity, now);
  assert.equal(state.pendingNotice, undefined);
  assert.deepEqual(handleHook(root, 'claude', input, { now: now + 1000, env }), {});
  assert.equal(handleHook(root, 'claude', input, { now: now + 360_000, env }).decision, undefined);
  assert.equal(readJson(path.join(root, statePath(key))).heldAt, now + 360_000);
});

test('Claude still holds interactive prompts without an Orca delivery signal', t => {
  const root = fixture(t);
  install(root, { providers: ['claude'] });
  const transcript_path = transcript(root, 'claude', 150_000, 1000, undefined, '5m');
  for (const [prompt, env] of [[orcaDispatch, {}], ['Continue the parser task.', { ORCA_TERMINAL_HANDLE: 'pane-123' }]]) {
    const out = handleHook(root, 'claude', {
      session_id: prompt, hook_event_name: 'UserPromptSubmit', transcript_path, prompt
    }, { now: 360_000, env });
    assert.equal(out.decision, 'block');
    assert.ok(out.reason.endsWith(prompt));
  }
});

test('Claude hook CLI delivers unattended prompts and Orca mail pointers with context', t => {
  const root = fixture(t);
  install(root, { providers: ['claude'] });
  const transcript_path = transcript(root, 'claude', 150_000, Date.now() - 360_000, undefined, '5m');
  const check = 'orca orchestration check --run run_123 --terminal pane-123';
  const pointers = [
    'You have 1 orchestration message. Run `orca orchestration check --terminal pane-123`.',
    'You have 1 orchestration message (msg_123abc). Run `orca orchestration check --terminal pane-123`.',
    ...['', ' (msg_123abc, msg_456def)'].map(ids =>
      `You have 2 new orchestration messages${ids} after delivery delivery_123, which you have not acknowledged. If you no longer have it, run \`${check}\` to see it again; once it is handled, run \`${check} --ack delivery_123\`, then \`${check}\` for the new mail.`)
  ];
  for (const [prompt, attended] of [['Continue the parser task.', '0'], ...pointers.map(pointer => [pointer, '1'])]) {
    const input = JSON.stringify({ session_id: prompt, cwd: root, hook_event_name: 'UserPromptSubmit', transcript_path, prompt });
    const out = spawnSync(process.execPath, [path.join(root, cliPath), 'hook', '--provider', 'claude'], {
      cwd: root, input, encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, CLAUDE_CODE_SESSION_ATTENDED: attended, ORCA_TERMINAL_HANDLE: 'pane-123', ORCA_CLI_COMMAND: '', ORCA_AGENT_SESSION_ID: '' }
    });
    assert.equal(out.status, 0, out.stderr);
    const result = JSON.parse(out.stdout);
    assert.equal(result.decision, undefined);
    assert.equal(result.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.match(result.hookSpecificOutput.additionalContext, attended === '0' ? /did not hold this prompt/ : /Cachetoast let this prompt continue/);
  }
});

test('Claude delivers an Orca dispatch when the session lock times out', t => {
  const root = fixture(t);
  install(root, { providers: ['claude'] });
  const context_tokens = 150_000;
  hook(root, 'claude', 'Stop', 1000, { context_tokens });
  const relative = statePath(keyFor('claude', 's1'));
  const before = fs.readFileSync(path.join(root, relative), 'utf8');
  const out = withFileLock(root, relative, () => handleHook(root, 'claude', {
    session_id: 's1', hook_event_name: 'UserPromptSubmit', context_tokens, prompt: orcaDispatch
  }, { now: 360_000, env: { ORCA_TERMINAL_HANDLE: 'pane-123' } }));
  assert.deepEqual(out, {
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext: 'Cachetoast skipped the handoff check because the session state was busy.'
    }
  });
  assert.equal(fs.readFileSync(path.join(root, relative), 'utf8'), before);
});

test('Claude delivers an Orca dispatch while recovering an earlier handoff notice', t => {
  const root = fixture(t);
  install(root, { providers: ['claude'] });
  const key = keyFor('claude', 's1');
  const input = {
    session_id: 's1', hook_event_name: 'UserPromptSubmit',
    transcript_path: transcript(root, 'claude', 150_000, 1000, undefined, '5m'),
    prompt: 'Previous interactive prompt'
  };
  assert.throws(() => handleHook(root, 'claude', input, {
    now: 360_000, presentHold: () => { throw new Error('stdout closed'); }
  }), /stdout closed/);
  const file = path.join(root, statePath(key));
  assert.equal(readJson(file).pendingNotice.prompt, input.prompt);
  const saved = runCli(root, ['handoff', '--key', key]);
  assert.equal(saved.status, 0, saved.stderr);
  assert.ok(saved.stdout.includes(input.prompt));
  const current = { ...input, prompt: orcaDispatch };
  const options = { now: 361_000, env: { ORCA_TERMINAL_HANDLE: 'pane-123' } };
  const recovered = handleHook(root, 'claude', current, options);
  assert.equal(recovered.decision, undefined);
  assert.equal(recovered.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.ok(recovered.hookSpecificOutput.additionalContext.includes(`/cachetoast-handoff ${key}`));
  assert.equal(runCli(root, ['handoff', '--key', key]).stdout, saved.stdout);
  assert.equal(readJson(file).pendingNotice, undefined);
  assert.deepEqual(handleHook(root, 'claude', current, { ...options, now: 362_000 }), {});
});

test('handoff names keep the previous subject without accumulating CT prefixes', t => {
  const root = fixture(t);
  const file = path.join(root, 'claude.jsonl');
  write(root, 'claude.jsonl', [
    { type: 'ai-title', aiTitle: 'Generic generated title' },
    { type: 'custom-title', customTitle: 'CT - CT - Parser unicode support' },
    { type: 'custom-title', customTitle: 'Unrelated agent', isSidechain: true }
  ].map(record => JSON.stringify(record)).join('\n'));
  const evidence = readTranscript(file, 'claude');
  const state = { sessionName: evidence.sessionName, objective: 'Continue' };
  assert.equal(handoffName(root, state), 'CT - Parser unicode support');
  assert.match(handoffPrompt(root, state), /Suggested session name: CT - Parser unicode support/);
  assert.equal(handoffName(root, { objective: 'Build the parser\nPreserve files' }), 'CT - Build the parser');
  assert.equal(handoffName(root, { sessionName: '\u001b[31mParser\u001b[0m\u0000 tests' }), 'CT - Parser tests');
  assert.equal(handoffName(root), `CT - ${path.basename(root)}`);
  // Persist the native title in state so a later transcript tail need not contain it.
  install(root);
  handleHook(root, 'claude', { session_id: 'named', hook_event_name: 'Stop', transcript_path: file }, { now: 0 });
  write(root, 'claude.jsonl', JSON.stringify({ type: 'assistant', message: { content: 'Added unicode tests' } }));
  handleHook(root, 'claude', { session_id: 'named', hook_event_name: 'Stop', transcript_path: file }, { now: 1 });
  assert.equal(handoffName(root, readJson(path.join(root, statePath(keyFor('claude', 'named'))))), 'CT - Parser unicode support');
});

test('handoff prefers the recorded hold time over copy order and falls back to file times without it', t => {
  const root = fixture(t);
  install(root, { providers: ['codex'] });
  const save = (id, now, mtime) => {
    const key = keyFor('codex', id);
    hook(root, 'codex', 'Stop', 0, { session_id: id, context_tokens: 150_000 });
    hook(root, 'codex', 'UserPromptSubmit', now, { session_id: id, prompt: id, context_tokens: 150_000 });
    const receipt = path.join(root, `.cachetoast/handoffs/${key}.md`);
    fs.utimesSync(receipt, mtime, mtime);
    return { key, receipt, state: path.join(root, statePath(key)), text: fs.readFileSync(receipt, 'utf8') };
  };
  const older = save('older', 1_500_000, 200), newer = save('newer', 1_500_001, 100);
  const latest = () => runCli(root, ['handoff', '--provider', 'codex']).stdout;
  assert.equal(latest(), newer.text);
  assert.equal(runCli(root, ['handoff', '--key', older.key]).stdout, older.text);
  const state = readJson(older.state);
  fs.writeFileSync(older.state, JSON.stringify({ ...state, heldAt: 1_500_001 }));
  assert.equal(latest(), older.key > newer.key ? older.text : newer.text);
  fs.writeFileSync(older.state, JSON.stringify({ ...state, heldAt: 1_500_002, heldReceiptHash: hash('different receipt') }));
  assert.equal(latest(), newer.text);
  fs.writeFileSync(older.state, JSON.stringify({ heldAt: 'invalid' }));
  assert.equal(latest(), newer.text);
  fs.writeFileSync(newer.state, '{}');
  assert.equal(latest(), older.text);
  fs.utimesSync(newer.receipt, 300, 300);
  assert.equal(latest(), newer.text);
  fs.utimesSync(older.receipt, 300, 300);
  assert.equal(latest(), older.key > newer.key ? older.text : newer.text);
});

test('handoff uses the recorded time of a separately keyed receipt, not the session filename', t => {
  const { root, input } = coldClaude(t);
  const save = (session_id, now, mtime) => {
    const prompt = `${input.prompt}\nSession: ${session_id}`;
    handleHook(root, 'claude', { ...input, session_id, prompt }, { now, env: orcaEnv, sendOrca: () => true });
    const { heldReceiptKey } = readJson(path.join(root, statePath(keyFor('claude', session_id))));
    const file = path.join(root, `.cachetoast/handoffs/${heldReceiptKey}.md`);
    fs.utimesSync(file, mtime, mtime);
  };
  save('first', 360_000, 200);
  save('second', 360_001, 100);
  assert.match(runCli(root, ['handoff', '--provider', 'claude']).stdout, /Session: second/);
});

test('installed Claude command and Codex skill load saved handoffs even when session state is lost', t => {
  const root = fixture(t); install(root, { providers: ['claude', 'codex'] });
  const installed = [
    ['claude', '.claude/commands/cachetoast-handoff.md'],
    ['codex', '.agents/skills/cachetoast-handoff/SKILL.md']
  ];
  const cases = installed.map(([provider, file], providerIndex) => {
    const markdown = fs.readFileSync(path.join(root, file), 'utf8');
    const commands = [...markdown.matchAll(/`node (\S+) (handoff --(?:key|provider) \S+)`/g)];
    assert.deepEqual(commands.map(command => command[1]), [cliPath, cliPath]);
    const [explicit, latest] = commands.map(command => command[2].split(' '));
    assert.deepEqual(explicit, ['handoff', '--key', 'KEY']);
    assert.deepEqual(latest, ['handoff', '--provider', provider]);
    const select = key => runCli(root, key === undefined ? latest : explicit.map(arg => arg === 'KEY' ? key : arg));
    const sessions = ['first', 'second'].map((id, index) => {
      const key = keyFor(provider, id), prompt = `Continue ${provider} ${id}`;
      hook(root, provider, 'Stop', 0, { session_id: id, context_tokens: 150_000 });
      const out = hook(root, provider, 'UserPromptSubmit', 1_500_000 + index, { session_id: id, context_tokens: 150_000, prompt });
      assert.equal(out.decision, 'block'); assert.ok(out.reason.includes(key));
      const receipt = path.join(root, `.cachetoast/handoffs/${key}.md`);
      // Order both providers' receipts without relying on filesystem clock precision.
      const mtime = 100 + providerIndex * 2 + index;
      fs.utimesSync(receipt, mtime, mtime);
      const saved = fs.readFileSync(receipt, 'utf8');
      assert.ok(saved.includes(`User’s pending continuation request:\n${prompt}\n`));
      return { key, receipt, saved, state: path.join(root, statePath(key)) };
    });
    return { select, sessions };
  });
  const success = (result, saved) => {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, saved);
  };
  const failure = (result, message) => {
    assert.equal(result.status, 1); assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
  };
  for (const { select, sessions: [first, second] } of cases) {
    success(select(first.key), first.saved);
    success(select(), second.saved);
    fs.unlinkSync(first.state);
    fs.writeFileSync(second.state, '{broken');
    success(select(first.key), first.saved);
    success(select(second.key), second.saved);
    success(select(), second.saved);
    fs.mkdirSync(first.state); // A directory cannot be read as a session state file.
    success(select(first.key), first.saved);
    failure(select('invalid'), /Use a session key from status/);
    fs.unlinkSync(first.receipt);
    failure(select(first.key), /No saved handoff for this session/);
    success(select(), second.saved);
    fs.unlinkSync(second.receipt);
    failure(select(), /No saved handoff yet/);
  }
});

test('Claude installs a plain 400K ceiling, preserves smaller limits and restores original spellings', t => {
  for (const [prior, expected] of [[undefined, '400000'], ['1M', '400000'], ['400000', '400000'], ['160k', '160000'], ['160000', '160000']]) {
    const root = fixture(t);
    if (prior) atomicWrite(root, claudeSettings, { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: prior } });
    install(root, { providers: ['claude'] });
    const window = () => readJson(path.join(root, claudeSettings))?.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
    assert.equal(window(), expected);
    update(root);
    assert.equal(window(), expected);
    update(root, { targetTokens: 200_000 });
    update(root);
    assert.equal(window(), expected === '160000' ? '160000' : '200000');
    const settings = readJson(path.join(root, claudeSettings));
    atomicWrite(root, claudeSettings, { ...settings, unrelated: true });
    assert.deepEqual(uninstall(root).warnings, []);
    assert.equal(window(), prior);
    assert.equal(readJson(path.join(root, claudeSettings)).unrelated, true);
  }
});

test('update keeps the shared cap of an earlier Claude install', t => {
  const root = fixture(t);
  install(root, { providers: ['claude'], targetTokens: 250_000 });
  update(root);
  assert.equal(readJson(path.join(root, claudeSettings)).env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '250000');
});

test('a native Claude boundary near 400K invalidates size and warmth until the new prefix is measured', t => {
  const root = fixture(t);
  install(root, { providers: ['claude'], cacheTtl: { claude: '5m' } });
  const transcript_path = transcript(root, 'claude', 367_000, 0, 'Before compaction', '1h');
  hook(root, 'claude', 'Stop', 0, { transcript_path });
  const append = record => fs.appendFileSync(transcript_path, JSON.stringify(record) + '\n');
  append({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 367_000 } });
  assert.deepEqual(hook(root, 'claude', 'UserPromptSubmit', 3_600_000, { transcript_path, prompt: 'Resume' }), {});
  const state = readJson(path.join(root, statePath(keyFor('claude', 's1'))));
  assert.equal(state.contextTokens, null);
  assert.equal(state.observedTtl, undefined);
  append(usageRecord('claude', 125_000, 3_600_001));
  assert.equal(hook(root, 'claude', 'UserPromptSubmit', 3_840_001, { transcript_path, prompt: 'Continue' }).decision, 'block');
});

test('Claude sessions use the TTL their latest cache write reports, over any configured TTL', t => {
  const root = fixture(t); install(root, { cacheTtl: { claude: '5m' } });
  const M = 60_000, transcript_path = transcript(root, 'claude', 150_000, 0, 'Done.', '1h');
  hook(root, 'claude', 'Stop', 0, { transcript_path });
  assert.deepEqual(hook(root, 'claude', 'UserPromptSubmit', 54 * M, { prompt: 'Still warm', transcript_path }), {});
  hook(root, 'claude', 'Stop', 54 * M, { transcript_path });
  const out = hook(root, 'claude', 'UserPromptSubmit', 109 * M, { prompt: 'Cold', transcript_path });
  assert.equal(out.decision, 'block'); assert.match(out.reason, /idle 55 min with a 1h cache TTL/);
  assert.match(runCli(root, ['status']).stdout, /"cacheTtl": "1h",\s+"ttlSource": "observed"/);
  // Switching to usage credits shortens the TTL, and the next write shows it.
  transcript(root, 'claude', 150_000, 200 * M, 'Done.', '5m');
  hook(root, 'claude', 'Stop', 200 * M, { transcript_path });
  assert.equal(hook(root, 'claude', 'UserPromptSubmit', 204 * M, { prompt: 'Cold sooner', transcript_path }).decision, 'block');
});
test('long and interrupted turns measure idle time from the latest model response', t => {
  const root = fixture(t); install(root);
  const M = 60_000, transcript_path = transcript(root, 'claude', 150_000, 0, 'Done.', '5m');
  hook(root, 'claude', 'Stop', 0, { transcript_path });
  hook(root, 'claude', 'UserPromptSubmit', M, { prompt: 'Long task', transcript_path });
  hook(root, 'claude', 'Stop', 6 * M, { transcript_path });
  assert.deepEqual(hook(root, 'claude', 'UserPromptSubmit', 6 * M + 1000, { prompt: 'Next', transcript_path }), {});
  // Interrupted turn: no Stop, but the transcript records a response at 15 min.
  transcript(root, 'claude', 150_000, 15 * M, 'Done.', '5m');
  assert.deepEqual(hook(root, 'claude', 'UserPromptSubmit', 16 * M, { prompt: 'After interrupt', transcript_path }), {});
});
test('session keys cannot traverse paths', t => {
  const root = fixture(t); install(root);
  assert.throws(() => safePath(root, '../escape'));
  assert.notEqual(runCli(root, ['handoff', '--key', '../escape']).status, 0);
});
test('transcripts distinguish per-request context from cumulative traffic and ignore tools/sidechains', t => {
  const root = fixture(t), file = path.join(root, 'transcript.jsonl');
  write(root, 'transcript.jsonl', [
    { type: 'user', message: { content: 'Fix parser' } },
    { type: 'assistant', timestamp: '2026-10-01T00:00:00Z', message: { content: [{ type: 'text', text: 'Need tests' }, { type: 'tool_use', input: 'secret' }], usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, output_tokens: 5 } } },
    { type: 'assistant', isSidechain: true, message: { content: 'Ignore this', usage: { input_tokens: 9999 } } }
  ].map(r => JSON.stringify(r)).join('\n') + '\n{partial');
  const a = readTranscript(file, 'claude'); assert.equal(a.contextTokens, 135); assert.equal(a.assistant, 'Need tests'); assert.equal(a.latestUser, 'Fix parser');
  write(root, 'transcript.jsonl', JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 999999 }, last_token_usage: { total_tokens: 1234 } } } }));
  assert.equal(readTranscript(file, 'codex').contextTokens, 1234);
});
for (const provider of ['claude', 'codex']) {
  test(`${provider} compaction markers invalidate old usage with or without usable summary text`, t => {
    const root = fixture(t); install(root);
    const M = 60_000, transcript_path = transcript(root, provider, 400_000);
    const append = record => fs.appendFileSync(transcript_path, JSON.stringify(record) + '\n');
    const compaction = text => provider === 'claude'
      ? { type: 'user', isCompactSummary: true, message: { content: text } }
      : { type: 'compacted', payload: { message: text } };
    const summary = 'Summary of parser work';
    append(compaction(summary));
    assert.equal(readTranscript(transcript_path, provider).contextTokens, null);
    const unusable = [undefined, '', ' \u001b[0m ', [null, { type: 'text', text: {} }, { type: 'tool_use', text: 'Ignored' }]];
    for (const [index, text] of unusable.entries()) {
      const now = index * 60 * M;
      append(usageRecord(provider, 400_000, now));
      assert.equal(readTranscript(transcript_path, provider).contextTokens, 400_000);
      hook(root, provider, 'Stop', now, { transcript_path });
      append(compaction(text));
      const after = readTranscript(transcript_path, provider);
      assert.equal(after.contextTokens, null);
      assert.equal(after.summary, summary);
      assert.deepEqual(hook(root, provider, 'UserPromptSubmit', now + 30 * M, { prompt: 'Back', transcript_path }), {});
    }
    const measuredAt = unusable.length * 60 * M;
    append(usageRecord(provider, 120_000, measuredAt));
    assert.equal(readTranscript(transcript_path, provider).contextTokens, 120_000);
    const out = hook(root, provider, 'UserPromptSubmit', measuredAt + 30 * M, { prompt: 'Back after new usage', transcript_path });
    assert.equal(out.decision, 'block'); assert.match(out.reason, /~120k-token session/);
    const receipt = fs.readFileSync(path.join(root, `.cachetoast/handoffs/${keyFor(provider, 's1')}.md`), 'utf8');
    assert.match(receipt, /Native compaction summary excerpt:\nSummary of parser work/);
  });
}
test('large transcripts are read from the tail only', t => {
  const root = fixture(t), file = path.join(root, 'big.jsonl');
  const filler = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(4000) } });
  write(root, 'big.jsonl', [JSON.stringify({ type: 'assistant', message: { content: 'old', usage: { input_tokens: 1 } } }), ...Array(400).fill(filler), JSON.stringify({ type: 'assistant', message: { content: 'new', usage: { input_tokens: 200000 } } })].join('\n'));
  const r = readTranscript(file, 'claude'); assert.equal(r.contextTokens, 200000); assert.equal(r.assistant, 'new');
});
test('installed hooks run from nested directories with shell-sensitive path names', t => {
  const root = fixture(t); install(root); fs.mkdirSync(path.join(root, 'nested'));
  const command = readJson(path.join(root, '.codex/hooks.json')).hooks.UserPromptSubmit[0].hooks[0].command;
  const run = cwd => spawnSync('/bin/sh', ['-c', command], { cwd, input: JSON.stringify({ session_id: 'nested', hook_event_name: 'UserPromptSubmit', cwd, prompt: 'hi' }), encoding: 'utf8' });
  const child = run(path.join(root, 'nested'));
  assert.equal(child.status, 0, child.stderr); assert.deepEqual(JSON.parse(child.stdout), {});
  assert.ok(fs.existsSync(path.join(root, statePath(keyFor('codex', 'nested')))));
  const outside = fixture(t), quiet = run(outside);
  assert.equal(quiet.status, 0); assert.equal(quiet.stdout, '');
});
function pausedHook(t, root, args, input, source) {
  const dir = fs.mkdtempSync(path.join(root, 'hook-gate-'));
  const gate = path.join(dir, 'release-hook'), preload = path.join(dir, 'pause-hook.mjs');
  const fifo = spawnSync('mkfifo', [gate], { encoding: 'utf8' });
  assert.equal(fifo.status, 0, fifo.stderr);
  write(dir, path.basename(preload), `import fs from 'node:fs';
const read = fs.readFileSync;
const pause = phase => {
  process.send(phase);
  read(${JSON.stringify(gate)});
};
${source}`);
  const child = fork(path.join(root, cliPath), args, { cwd: root, silent: true, execArgv: ['--import', preload] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const reached = once(child, 'message', { signal: AbortSignal.timeout(10_000) }).then(([phase]) => phase);
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const completed = new Promise(resolve => child.once('close', (status, signal) => resolve({ status, signal, stdout, stderr })));
  child.stdin.end(input);
  const release = () => {
    const out = spawnSync('/bin/sh', ['-c', 'printf release > "$1"', 'sh', gate], { timeout: 10_000 });
    assert.equal(out.status, 0, out.error?.message);
  };
  return { child, reached, completed, release };
}
for (const stage of ['lock marker', 'state file']) {
  test(`a hook reaps the orphaned ${stage} temp after a crash`, { timeout: 30_000 }, async t => {
    const root = fixture(t); install(root, { providers: ['codex'] });
    const file = path.join(root, statePath(keyFor('codex', 's1'))), lock = `${file}.lock`;
    const isMarker = stage === 'lock marker', dir = isMarker ? lock : path.dirname(file);
    const args = ['hook', '--provider', 'codex', '--repo', root];
    const input = JSON.stringify({ session_id: 's1', hook_event_name: 'Stop' });
    hook(root, 'codex', 'Stop', 1000);
    const destination = isMarker ? `path.dirname(to) === ${JSON.stringify(lock)}` : `to === ${JSON.stringify(file)}`;
    const writer = pausedHook(t, root, args, input, `
import path from 'node:path';
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (from.endsWith('.tmp') && ${destination}) pause(from);
  return rename(from, to);
};`);
    const temp = await writer.reached;
    assert.equal(path.dirname(temp), dir);
    assert.ok(fs.existsSync(temp));
    // A lock publication can race another acquisition. State writes can race other sessions.
    assert.deepEqual(hook(root, 'codex', 'Stop', 2000, { session_id: isMarker ? 's1' : 'other' }), {});
    assert.ok(fs.existsSync(temp), 'the live writer still owns its temp');
    const beforeCrash = fs.readFileSync(file, 'utf8');
    writer.child.kill('SIGKILL');
    assert.equal((await writer.completed).signal, 'SIGKILL');
    assert.equal(fs.readFileSync(file, 'utf8'), beforeCrash);
    assert.ok(fs.existsSync(temp), 'the crash left a temp');

    const prefix = isMarker ? path.join(dir, `${writer.child.pid}-`) : `${file}.`;
    const folder = `${prefix}${randomUUID()}.tmp`, symlink = `${prefix}${randomUUID()}.tmp`;
    fs.mkdirSync(folder);
    fs.symlinkSync(file, symlink);
    const unrelated = path.join(dir, 'notes.tmp');
    fs.writeFileSync(unrelated, 'keep');
    assert.deepEqual(hook(root, 'codex', 'Stop', 3000), {});
    assert.equal(fs.existsSync(temp), false);
    assert.equal(readJson(file).lastActivity, 3000);
    assert.ok(fs.lstatSync(folder).isDirectory());
    assert.ok(fs.lstatSync(symlink).isSymbolicLink());
    assert.equal(fs.readFileSync(unrelated, 'utf8'), 'keep');
  });
}
test('concurrent prompt processes serialize and preserve the original held prompt', { timeout: 30_000 }, async t => {
  const root = fixture(t); install(root, { providers: ['codex'] });
  const key = keyFor('codex', 's1'), file = path.join(root, statePath(key));
  hook(root, 'codex', 'Stop', 0, { context_tokens: 150_000 });
  const before = fs.readFileSync(file, 'utf8');
  const args = ['hook', '--provider', 'codex', '--repo', root];
  const event = prompt => JSON.stringify({ session_id: 's1', hook_event_name: 'UserPromptSubmit', context_tokens: 150_000, prompt });
  // Gate both processes so the second has observed real contention before the first is released.
  const first = pausedHook(t, root, args, event('First prompt'), `
fs.readFileSync = (file, ...args) => {
  const data = read(file, ...args);
  if (file === ${JSON.stringify(file)}) pause('state read');
  return data;
};
`);
  assert.equal(await first.reached, 'state read');
  const second = pausedHook(t, root, args, event('Overlapping prompt'), `
const wait = Atomics.wait;
Atomics.wait = (...args) => {
  Atomics.wait = wait;
  pause('waiting for session');
  return wait(...args);
};
`);
  assert.equal(await second.reached, 'waiting for session');
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  first.release();
  const { status, stdout, stderr } = await first.completed;
  assert.equal(status, 0, stderr);
  const hold = JSON.parse(stdout);
  assert.equal(hold.decision, 'block');
  assert.match(hold.reason, /Your held prompt:\nFirst prompt$/);
  second.release();
  const overlap = await second.completed;
  assert.equal(overlap.status, 0, overlap.stderr);
  assert.deepEqual(JSON.parse(overlap.stdout), {});
  const state = readJson(file);
  assert.equal(state.activityId, JSON.parse(before).activityId + 1);
  assert.equal(state.latestUser, 'Overlapping prompt');
  assert.equal(state.pendingNotice, undefined);
  const select = () => runCli(root, ['handoff', '--key', key]);
  const saved = select();
  assert.equal(saved.status, 0, saved.stderr);
  assert.match(saved.stdout, /User’s pending continuation request:\nFirst prompt\n/);
  assert.doesNotMatch(saved.stdout, /Overlapping prompt/);
  for (const prompt of ['First prompt', 'Overlapping prompt']) {
    const repeated = runCli(root, args, event(prompt));
    assert.equal(repeated.status, 0, repeated.stderr); assert.deepEqual(JSON.parse(repeated.stdout), {});
    assert.equal(select().stdout, saved.stdout);
  }
});
test('contention timeout blocks prompts and preserves Stop and idle state', { timeout: 30_000 }, async t => {
  const root = fixture(t); install(root, { providers: ['codex'] });
  const key = keyFor('codex', 's1'), file = path.join(root, statePath(key)), lock = `${file}.lock`;
  const args = ['hook', '--provider', 'codex', '--repo', root];
  const event = (name, prompt) => JSON.stringify({ session_id: 's1', hook_event_name: name, context_tokens: 150_000, prompt });
  hook(root, 'codex', 'Stop', 0, { context_tokens: 150_000 });
  const before = fs.readFileSync(file, 'utf8');
  const first = pausedHook(t, root, args, event('UserPromptSubmit', 'Original prompt'), `
fs.readFileSync = (file, ...args) => {
  const data = read(file, ...args);
  if (file === ${JSON.stringify(file)}) pause('state read');
  return data;
};
`);
  assert.equal(await first.reached, 'state read');
  const markers = fs.readdirSync(lock), busy = /still updating this session.*again to retry/;
  assert.equal(markers.length, 1);
  const current = 'Contending prompt\nKeep this line too.';
  const overlap = runCli(root, args, event('UserPromptSubmit', current));
  assert.equal(overlap.status, 0, overlap.stderr);
  const blocked = JSON.parse(overlap.stdout);
  assert.equal(blocked.decision, 'block');
  assert.match(blocked.systemMessage, busy);
  assert.equal(blocked.reason, `${blocked.systemMessage}\n\nYour current blocked prompt:\n${current}`);
  const probe = path.join(root, 'unavailable-owner-probe.mjs');
  write(root, path.basename(probe), `import fs from 'node:fs';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const { spawnSync } = cp, { statSync } = fs;
cp.spawnSync = (file, args, ...options) => {
  if (file === '/usr/sbin/lsof' && args.includes(${JSON.stringify(String(first.child.pid))})) {
    if (!fs.existsSync('lsof-args.json')) fs.writeFileSync('lsof-args.json', JSON.stringify(args));
    return { status: 1, stdout: '' };
  }
  return spawnSync(file, args, ...options);
};
fs.statSync = (file, ...options) => {
  if (typeof file === 'string' && file.startsWith('/proc/${first.child.pid}/fd/')) {
    throw Object.assign(new Error('Process descriptors unavailable'), { code: 'EACCES' });
  }
  return statSync(file, ...options);
};
syncBuiltinESMExports();
`);
  const unverified = runCli(root, args, event('UserPromptSubmit', current), root, ['--import', probe]);
  assert.equal(unverified.status, 0, unverified.stderr);
  const warning = JSON.parse(unverified.stdout);
  assert.equal(warning.decision, undefined);
  assert.match(warning.systemMessage, /skipped this check: Could not verify the session lock owner after waiting/);
  if (process.platform === 'darwin') {
    assert.ok(readJson(path.join(root, 'lsof-args.json'))?.includes('-b'), 'expected lsof to skip blocking mount lookups');
  }
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(lock), markers);
  const stop = runCli(root, args, event('Stop'));
  assert.equal(stop.status, 0, stop.stderr);
  assert.match(JSON.parse(stop.stdout).systemMessage, busy);
  const { lastActivity, activityId } = JSON.parse(before);
  const idleInput = JSON.stringify({ session_id: 's1', lastActivity, activityId, status: 'succeeded' });
  const idle = runCli(root, ['idle', '--provider', 'codex'], idleInput);
  assert.equal(idle.status, 1); assert.match(idle.stderr, busy);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(lock), markers);
  first.release();
  const original = await first.completed;
  assert.equal(original.status, 0, original.stderr);
  assert.match(JSON.parse(original.stdout).reason, /Your held prompt:\nOriginal prompt$/);
  assert.deepEqual(fs.readdirSync(lock), []);
  const retry = runCli(root, args, event('UserPromptSubmit', current));
  assert.equal(retry.status, 0, retry.stderr);
  assert.deepEqual(JSON.parse(retry.stdout), {});
  const staleIdle = runCli(root, ['idle', '--provider', 'codex'], idleInput);
  assert.equal(staleIdle.status, 0, staleIdle.stderr);
  assert.equal(JSON.parse(staleIdle.stdout), false);
});
test('a recycled PID cannot keep an acquisition even if its descriptor slot is reused', { timeout: 30_000 }, async t => {
  const root = fixture(t); install(root, { providers: ['codex'] });
  const key = keyFor('codex', 's1'), lock = path.join(root, `${statePath(key)}.lock`);
  hook(root, 'codex', 'Stop', 0, { context_tokens: 150_000 });
  const args = ['hook', '--provider', 'codex', '--repo', root];
  const otherFile = path.join(root, statePath(keyFor('codex', 'unrelated'))), otherLock = `${otherFile}.lock`;
  const unrelated = pausedHook(t, root, args, JSON.stringify({ session_id: 'unrelated', hook_event_name: 'Stop' }), `
fs.readFileSync = (file, ...args) => {
  if (file === ${JSON.stringify(otherFile)}) pause('unrelated owner');
  return read(file, ...args);
};
`);
  assert.equal(await unrelated.reached, 'unrelated owner');
  const [otherMarker] = fs.readdirSync(otherLock);
  const slot = fs.readFileSync(path.join(otherLock, otherMarker), 'utf8');
  assert.match(slot, /^fd:\d+\n$/);
  // Simulate replacement by a live PID with the old slot open on a different marker inode,
  // plus a marker whose slot is completely absent from that process.
  for (const descriptor of [slot, 'fd:1000000000\n']) {
    fs.writeFileSync(path.join(lock, `${unrelated.child.pid}-${randomUUID()}`), descriptor);
  }
  const event = JSON.stringify({ session_id: 's1', hook_event_name: 'UserPromptSubmit', context_tokens: 150_000, prompt: 'New prompt' });
  const recovered = runCli(root, args, event);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.match(JSON.parse(recovered.stdout).reason, /Your held prompt:\nNew prompt$/);
  assert.deepEqual(fs.readdirSync(lock), []);
  assert.deepEqual(fs.readdirSync(otherLock), [otherMarker]);
  unrelated.release();
  const stopped = await unrelated.completed;
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.deepEqual(fs.readdirSync(otherLock), []);

  // Old releases published empty files. Keep the marker while the PID exists, but let work continue.
  const legacy = path.join(lock, `${process.pid}-${randomUUID()}`);
  fs.writeFileSync(legacy, '');
  const state = path.join(root, statePath(key)), before = fs.readFileSync(state, 'utf8');
  const busy = runCli(root, args, event);
  assert.equal(busy.status, 0, busy.stderr);
  const warning = JSON.parse(busy.stdout);
  assert.equal(warning.decision, undefined);
  assert.match(warning.systemMessage, /skipped this check: Could not verify the session lock owner after waiting/);
  assert.equal(fs.readFileSync(state, 'utf8'), before);
  assert.equal(fs.readFileSync(legacy, 'utf8'), '');
});
test('the next hook recovers after its predecessor dies between saving state and publishing a receipt', { timeout: 30_000 }, async t => {
  const root = fixture(t); install(root, { providers: ['codex'] });
  const key = keyFor('codex', 's1'), file = path.join(root, statePath(key));
  const lock = `${file}.lock`, args = ['hook', '--provider', 'codex', '--repo', root];
  const event = prompt => JSON.stringify({ session_id: 's1', hook_event_name: 'UserPromptSubmit', context_tokens: 150_000, prompt });
  const select = () => runCli(root, ['handoff', '--provider', 'codex']);
  hook(root, 'codex', 'Stop', 0, { context_tokens: 150_000 });
  assert.equal(hook(root, 'codex', 'UserPromptSubmit', 1_500_000, { context_tokens: 150_000, prompt: 'Prior hold' }).decision, 'block');
  hook(root, 'codex', 'Stop', 1_500_001, { context_tokens: 150_000 });
  const prior = select();
  assert.equal(prior.status, 0, prior.stderr);
  assert.match(prior.stdout, /User’s pending continuation request:\nPrior hold\n/);
  const { child, reached, completed } = pausedHook(t, root, args, event('Interrupted prompt'), `
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  rename(from, to);
  if (to === ${JSON.stringify(file)}) pause('state saved');
};
`);
  assert.equal(await reached, 'state saved');
  const [marker, ...others] = fs.readdirSync(lock);
  assert.match(marker, new RegExp(`^${child.pid}-`));
  assert.deepEqual(others, []);
  const staged = readJson(file);
  assert.ok(staged.heldAt > staged.lastActivity);
  assert.ok(staged.heldReceiptHash);
  assert.notEqual(staged.heldReceiptHash, hash(prior.stdout));
  assert.equal(child.kill('SIGKILL'), true);
  const killed = await completed;
  assert.equal(killed.signal, 'SIGKILL');
  assert.equal(killed.stdout, '');
  assert.deepEqual(fs.readdirSync(lock), [marker]);
  assert.equal(select().stdout, prior.stdout);
  fs.writeFileSync(path.join(lock, `${child.pid}-${randomUUID()}`), ''); // Dead legacy owner.

  const retry = runCli(root, args, event('Recovered prompt'));
  assert.equal(retry.status, 0, retry.stderr);
  const hold = JSON.parse(retry.stdout);
  assert.equal(hold.decision, 'block');
  assert.match(hold.reason, /Your held prompt:\nRecovered prompt$/);
  assert.deepEqual(fs.readdirSync(lock), []);
  const selected = select();
  assert.equal(selected.status, 0, selected.stderr);
  assert.match(selected.stdout, /User’s pending continuation request:\nRecovered prompt\n/);
  assert.equal(readJson(file).heldReceiptHash, hash(selected.stdout));
});
for (const provider of ['claude', 'codex']) test(`${provider}: the next prompt recovers the original handoff after the publisher dies after publishing and before stdout`, { timeout: 30_000 }, async t => {
  const root = fixture(t); install(root, { providers: [provider] });
  const key = keyFor(provider, 's1'), file = path.join(root, statePath(key));
  const args = ['hook', '--provider', provider, '--repo', root];
  const event = prompt => JSON.stringify({ session_id: 's1', hook_event_name: 'UserPromptSubmit', context_tokens: 150_000, prompt });
  const select = () => runCli(root, ['handoff', '--key', key]);
  const status = () => {
    const out = runCli(root, ['status']);
    assert.equal(out.status, 0, out.stderr);
    const data = JSON.parse(out.stdout);
    assert.deepEqual(data.handoffs, [key]);
    return data.sessions.find(session => session.key === key);
  };
  hook(root, provider, 'Stop', 0, { context_tokens: 150_000 });
  const original = 'First prompt 😀\nKeep this exact text.';
  const publisher = pausedHook(t, root, args, event(original), `
const write = process.stdout.write;
process.stdout.write = function (...args) {
  pause('before stdout');
  return write.apply(this, args);
};
`);
  assert.equal(await publisher.reached, 'before stdout');
  const saved = select();
  assert.equal(saved.status, 0, saved.stderr);
  assert.ok(saved.stdout.includes(`User’s pending continuation request:\n${original}\n`));
  assert.equal(readJson(file).heldReceiptHash, hash(saved.stdout));
  assert.equal(publisher.child.kill('SIGKILL'), true);
  const killed = await publisher.completed;
  assert.equal(killed.signal, 'SIGKILL');
  assert.equal(killed.stdout, '');

  assert.equal(status().noticePending, true);
  assert.equal(status().noticePending, true); // Status does not consume a notice.
  const current = 'Different prompt\nKeep this one too.';
  const next = event(current);
  const retry = runCli(root, args, next);
  assert.equal(retry.status, 0, retry.stderr);
  const recovered = JSON.parse(retry.stdout);
  assert.equal(recovered.decision, 'block');
  const notice = provider === 'codex' ? recovered.systemMessage : recovered.reason;
  assert.match(notice, /recovered the saved handoff/);
  assert.match(notice, /Send your current prompt again to continue here/);
  assert.ok(notice.includes(`${provider === 'codex' ? '$' : '/'}cachetoast-handoff ${key}`));
  assert.ok(recovered.reason.endsWith(`Your original held prompt:\n${original}\n\nYour current blocked prompt:\n${current}`));
  assert.equal(select().stdout, saved.stdout);
  assert.equal(status().noticePending, false);
  const continued = runCli(root, args, next);
  assert.equal(continued.status, 0, continued.stderr);
  assert.deepEqual(JSON.parse(continued.stdout), {});
  assert.equal(readJson(file).latestUser, current);
  assert.equal(select().stdout, saved.stdout);
});
test('failed hold writes fail open and preserve the previous receipt and session state', t => {
  const root = fixture(t); install(root, { providers: ['codex'] });
  const key = keyFor('codex', 's1'), file = path.join(root, statePath(key));
  const receipt = path.join(root, `.cachetoast/handoffs/${key}.md`);
  const context_tokens = 150_000;
  hook(root, 'codex', 'Stop', 0, { context_tokens });
  assert.equal(hook(root, 'codex', 'UserPromptSubmit', 1_500_000, { context_tokens, prompt: 'Prior hold' }).decision, 'block');
  hook(root, 'codex', 'Stop', 1_500_001, { context_tokens });
  const before = fs.readFileSync(file, 'utf8'), saved = fs.readFileSync(receipt, 'utf8'), mtime = fs.statSync(receipt).mtimeMs;
  const args = ['hook', '--provider', 'codex', '--repo', root];
  const input = JSON.stringify({ session_id: 's1', hook_event_name: 'UserPromptSubmit', context_tokens, prompt: 'Later prompt' });
  const preload = 'obstruct-state-write.mjs';
  // Let the state read succeed, then force a real rename error by obstructing the destination.
  write(root, preload, `import fs from 'node:fs';
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (to !== ${JSON.stringify(file)}) return rename(from, to);
  const original = to + '.original';
  rename(to, original);
  fs.mkdirSync(to);
  try { rename(from, to); }
  finally { fs.rmdirSync(to); rename(original, to); }
};
`);
  const failed = out => {
    assert.equal(out.status, 0, out.stderr);
    const response = JSON.parse(out.stdout);
    assert.equal(response.decision, undefined);
    assert.match(response.systemMessage, /Cachetoast skipped this check:.*(?:EISDIR|ENOTDIR).*rename/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  };
  failed(runCli(root, args, input, root, ['--import', path.join(root, preload)]));
  assert.equal(fs.readFileSync(receipt, 'utf8'), saved);
  assert.equal(fs.statSync(receipt).mtimeMs, mtime);
  // Now fail the final receipt write. The staged state must be restored and the hold can be retried.
  fs.renameSync(receipt, receipt + '.saved');
  fs.mkdirSync(receipt);
  failed(runCli(root, args, input));
  fs.rmdirSync(receipt);
  fs.renameSync(receipt + '.saved', receipt);
  const latest = runCli(root, ['handoff', '--provider', 'codex']);
  assert.equal(latest.status, 0, latest.stderr); assert.equal(latest.stdout, saved);
  const retry = runCli(root, args, input);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(JSON.parse(retry.stdout).decision, 'block');
  assert.match(fs.readFileSync(receipt, 'utf8'), /User’s pending continuation request:\nLater prompt\n/);
});
test('hook errors fail open with a warning; corrupt state resets', t => {
  const root = fixture(t); install(root);
  write(root, statePath(keyFor('codex', 'bad')), '{broken');
  const event = JSON.stringify({ session_id: 'bad', hook_event_name: 'UserPromptSubmit', cwd: root, prompt: 'Continue' });
  const reset = runCli(root, ['hook', '--provider', 'codex'], event);
  assert.equal(reset.status, 0); assert.deepEqual(JSON.parse(reset.stdout), {});
  write(root, '.cachetoast/config.json', '{broken');
  const broken = runCli(root, ['hook', '--provider', 'codex'], event);
  assert.equal(broken.status, 0); const out = JSON.parse(broken.stdout);
  assert.equal(out.decision, undefined); assert.match(out.systemMessage, /skipped this check/);
  assert.match(JSON.parse(runCli(root, ['hook', '--provider', 'codex'], 'not json').stdout).systemMessage, /skipped/);
});
test('valid JSON that is not a state object resets like corrupt state', t => {
  const root = fixture(t); install(root);
  for (const [i, bad] of ['5', '"text"', '[]', 'true', 'null'].entries()) {
    const id = `shape-${i}`;
    write(root, statePath(keyFor('codex', id)), bad);
    assert.deepEqual(handleHook(root, 'codex', { session_id: id, hook_event_name: 'UserPromptSubmit', cwd: root, prompt: 'Go' }, { now: 1000 }), {}, bad);
    assert.equal(readJson(path.join(root, statePath(keyFor('codex', id)))).sessionId, id);
  }
});
test('handoff treats corrupt and non-object session state as absent', t => {
  const root = fixture(t), sessionId = 'handoff-recovery';
  const file = statePath(keyFor('pi', sessionId));
  const fallback = handoffFor(root, 'pi', sessionId);
  assert.match(fallback, /Original request excerpt:\n\(unavailable;/);
  for (const invalid of ['5', '"text"', '[]', 'true', 'false', '0', 'null', '', '{"objective":']) {
    write(root, file, invalid);
    assert.equal(handoffFor(root, 'pi', sessionId), fallback, JSON.stringify(invalid));
    assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), invalid);
  }
});
test('review regressions: stale evidence, launcher', t => {
  // Unreadable transcript: cached size must not warn.
  const a = fixture(t); install(a);
  const transcript_path = transcript(a, 'claude', 150_000);
  hook(a, 'claude', 'Stop', 0, { transcript_path });
  fs.rmSync(transcript_path);
  assert.deepEqual(hook(a, 'claude', 'UserPromptSubmit', 3_600_000, { prompt: 'Go', transcript_path }), {});
  // Launcher fails open when the vendored CLI is missing.
  const d = fixture(t); install(d);
  const command = readJson(path.join(d, '.claude/settings.json')).hooks.UserPromptSubmit[0].hooks[0].command;
  fs.rmSync(path.join(d, '.cachetoast/runtime/bin/cachetoast.mjs'));
  const child = spawnSync('/bin/sh', ['-c', command], { cwd: d, input: '{}', encoding: 'utf8' });
  assert.equal(child.status, 0); assert.match(JSON.parse(child.stdout).systemMessage, /skipped/);
});
test('Pi clears the footer for corrupt and non-object state without reading context usage', async t => {
  const root = fixture(t), sessionId = 'pi-footer-recovery', on = {}, notices = [];
  const file = statePath(keyFor('pi', sessionId));
  install(root, { providers: ['pi'] });
  const { default: extension } = await import(pathToFileURL(path.join(root, '.cachetoast/runtime/lib/pi-extension.mjs')).href);
  extension({ on: (name, handler) => { on[name] = handler; }, registerCommand() {} });
  t.after(() => on.session_shutdown());

  let status, usageReads = 0;
  const ctx = {
    cwd: root, sessionManager: { getSessionId: () => sessionId }, isIdle: () => true,
    getContextUsage: () => { usageReads++; return { tokens: 150_000 }; },
    ui: { notify: text => notices.push(text), setStatus: (_name, text) => { status = text; } }
  };
  const cold = JSON.stringify({ lastActivity: 0, observedTtl: '5m' });
  for (const invalid of ['{"lastActivity":', '5', '"text"', '[]', 'true', 'false', '0', 'null', '']) {
    write(root, file, cold);
    on.session_start({}, ctx);
    assert.equal(status, 'cache cold · 150k · /handoff');

    write(root, file, invalid);
    usageReads = 0;
    on.session_start({}, ctx);
    assert.equal(status, undefined, JSON.stringify(invalid));
    assert.equal(usageReads, 0, JSON.stringify(invalid));
    assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), invalid);
  }
  assert.deepEqual(notices, []);
});
test('Pi extension: idle warning, /handoff, idle-time context cap, fail open', async t => {
  const root = fixture(t); install(root, { providers: ['pi'] });
  assert.equal(fs.existsSync(path.join(root, '.pi/settings.json')), false);
  assert.match(fs.readFileSync(path.join(root, '.pi/extensions/cachetoast.ts'), 'utf8'), /runtime\/lib\/pi-extension\.mjs/);
  const { default: extension } = await import(pathToFileURL(path.join(root, '.cachetoast/runtime/lib/pi-extension.mjs')).href);
  const on = {}, commands = {}, notices = [], statuses = [];
  const sourceName = 'Parser unicode support';
  let sessionName = null;
  extension({ on: (event, handler) => { on[event] = handler; }, registerCommand: (name, command) => { commands[name] = command; } });
  let tokens = 150_000, compactions = 0, editor = null, parent = null, broken = false;
  fs.mkdirSync(path.join(root, 'nested'));
  const ctx = {
    cwd: path.join(root, 'nested'),
    ui: { notify: message => notices.push(message), setEditorText: text => { editor = text; }, setStatus: (key, text) => statuses.push([key, text]) },
    sessionManager: { getSessionId: () => 'p1', getSessionFile: () => '/sessions/p1.jsonl', getSessionName: () => sourceName },
    getContextUsage: () => { if (broken) throw new Error('usage offline'); return { tokens }; },
    isIdle: () => true,
    compact: options => { compactions++; options.onComplete(); },
    newSession: async options => { parent = options.parentSession; await options.setup({ appendSessionInfo: name => { sessionName = name; } }); await options.withSession(ctx); return {}; },
    model: { provider: 'anthropic', api: 'anthropic-messages', id: 'claude-opus-5-5' }
  };
  const statefile = path.join(root, statePath(keyFor('pi', 'p1')));
  const idleFor = ms => { const state = readJson(statefile); state.lastActivity = Date.now() - ms; atomicWrite(root, statePath(keyFor('pi', 'p1')), state); };
  assert.deepEqual(on.input({ text: 'Build the parser', source: 'interactive' }, ctx), { action: 'continue' });
  on.agent_end({ messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Parser done; tests remain.' }] }] });
  on.session_start({}, ctx);
  on.agent_settled({}, ctx);
  assert.equal(notices.length, 0); assert.equal(compactions, 0);
  assert.deepEqual(statuses.at(-1), ['cachetoast', 'cache warm 4m · 150k']);
  // The TTL is guessed from the model: Claude writes 5m; anything else assumes 30m.
  const claude = ctx.model; ctx.model = { provider: 'openai', api: 'openai-responses', id: 'gpt-6.1' }; on.session_start({}, ctx);
  assert.deepEqual(statuses.at(-1), ['cachetoast', 'cache warm 25m · 150k']);
  ctx.model = claude;
  idleFor(10 * 60_000);
  on.session_start({}, ctx);
  assert.deepEqual(statuses.at(-1), ['cachetoast', 'cache cold · 150k · /handoff']);
  on.session_shutdown({}, ctx);
  on.input({ text: 'Steer', source: 'interactive', streamingBehavior: 'steer' }, ctx);
  assert.equal(notices.length, 0);
  assert.deepEqual(on.input({ text: 'Add unicode tests', source: 'interactive' }, ctx), { action: 'handled' });
  assert.match(notices[0], /~150k-token session has been idle 10 min/); assert.match(notices[0], /\/handoff/);
  assert.equal(editor, 'Add unicode tests');
  assert.deepEqual(on.input({ text: 'Add unicode tests', source: 'interactive' }, ctx), { action: 'continue' });
  assert.equal(notices.length, 1);
  on.agent_end({ messages: [{ role: 'assistant', content: 'Unicode tests now pass.' }] });
  on.agent_settled({}, ctx);
  await commands.handoff.handler('', ctx);
  assert.equal(sessionName, 'CT - Parser unicode support');
  assert.match(editor, /Suggested session name: CT - Parser unicode support/);
  assert.equal(parent, '/sessions/p1.jsonl'); assert.match(editor, /Unicode tests now pass/); assert.match(editor, /Add unicode tests/); assert.match(editor, /Build the parser/);
  assert.doesNotMatch(editor, /Parser done; tests remain|pending continuation request/);
  tokens = 260_000; on.agent_settled({}, ctx); assert.equal(compactions, 1);
  broken = true; notices.length = 0;
  assert.deepEqual(on.input({ text: 'Go', source: 'interactive' }, ctx), { action: 'continue' });
  assert.match(notices[0], /skipped this check: usage offline/);
});
test('Pi reconciles a saved handoff and uses fresh excerpts when its hold cycle ends', async t => {
  const root = fixture(t); install(root, { providers: ['pi'] });
  const { default: extension } = await import(pathToFileURL(path.join(root, '.cachetoast/runtime/lib/pi-extension.mjs')).href);
  const sessionId = 'pi-replay', key = keyFor('pi', sessionId), on = {}, commands = {}, notices = [];
  const context_tokens = 150_000;
  const input = { session_id: sessionId, context_tokens };
  handleHook(root, 'pi', { ...input, hook_event_name: 'Stop' }, { now: 0 });
  assert.throws(() => handleHook(root, 'pi', { ...input, hook_event_name: 'UserPromptSubmit', prompt: 'Original Pi prompt' }, {
    now: 1_500_000, presentHold: () => { throw new Error('UI stopped'); }
  }), /UI stopped/);

  extension({ on: (name, fn) => { on[name] = fn; }, registerCommand: (name, command) => { commands[name] = command; } });
  let editor, status;
  const ctx = {
    cwd: root, sessionManager: { getSessionId: () => sessionId, getSessionFile: () => '/sessions/pi-replay.jsonl' },
    isIdle: () => true, getContextUsage: () => ({ tokens: context_tokens }),
    ui: { notify: text => notices.push(text), setEditorText: text => { editor = text; }, setStatus: (_name, text) => { status = text; } },
    newSession: async ({ withSession }) => withSession({ ui: ctx.ui })
  };
  t.after(() => on.session_shutdown());
  on.session_start({}, ctx);
  assert.equal(status, 'held prompt saved · /handoff');
  const next = { text: 'Different Pi prompt', source: 'interactive' };
  assert.deepEqual(on.input(next, ctx), { action: 'handled' });
  assert.equal(editor, next.text);
  assert.match(notices[0], /recovered the saved handoff/);
  assert.match(notices[0], /Your held prompt:\nOriginal Pi prompt$/);
  await commands.handoff.handler('', ctx);
  assert.match(editor, /User’s pending continuation request:\nOriginal Pi prompt\n/);
  assert.doesNotMatch(editor, /Different Pi prompt/);
  const saved = editor;
  const heldState = readJson(path.join(root, statePath(key)));
  atomicWrite(root, statePath(key), { ...heldState, heldReceiptHash: hash('A different receipt') });
  await commands.handoff.handler('', ctx);
  assert.doesNotMatch(editor, /Original Pi prompt|pending continuation request/);
  atomicWrite(root, statePath(key), heldState);

  assert.deepEqual(on.input(next, ctx), { action: 'continue' });
  assert.equal(notices.filter(notice => notice.includes('recovered the saved handoff')).length, 1);
  await commands.handoff.handler('', ctx);
  assert.match(editor, /Latest user request excerpt:\nDifferent Pi prompt\n/);
  assert.doesNotMatch(editor, /Original Pi prompt|pending continuation request/);
  assert.equal(runCli(root, ['handoff', '--key', key]).stdout, saved);

  const later = readJson(path.join(root, statePath(key))).lastActivity + 1_500_000;
  assert.equal(handleHook(root, 'pi', { ...input, hook_event_name: 'UserPromptSubmit', prompt: 'Second Pi hold' }, { now: later }).decision, 'block');
  await commands.handoff.handler('', ctx);
  assert.match(editor, /User’s pending continuation request:\nSecond Pi hold\n/);
  // Stop ends the cycle on its own, even when its clock reads earlier than heldAt.
  handleHook(root, 'pi', { ...input, hook_event_name: 'Stop', last_assistant_message: 'Newer Pi work completed' }, { now: later - 1 });
  await commands.handoff.handler('', ctx);
  assert.match(editor, /Latest assistant excerpt \(unverified\):\nNewer Pi work completed\n/);
  assert.doesNotMatch(editor, /Second Pi hold|pending continuation request/);
});

test('OMP detection handles a clean repo, PATH, and the user directory', t => {
  const root = fixture(t), home = fixture(t), bin = fixture(t);
  const env = { ...process.env, HOME: home, PATH: bin };
  const init = () => spawnSync(process.execPath, [path.resolve('bin/cachetoast.mjs'), 'init'], { cwd: root, encoding: 'utf8', env });
  assert.deepEqual(detectProviders(env), []);
  assert.match(init().stderr, /No .* installation found/);
  assert.deepEqual(fs.readdirSync(root), []);
  write(bin, 'omp', '#!/bin/sh\n');
  fs.chmodSync(path.join(bin, 'omp'), 0o755);
  assert.deepEqual(detectProviders(env), ['omp']);
  const result = init();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\(OMP\).*OMP: launch from the repo root/s);
  fs.mkdirSync(path.join(home, '.omp'));
  assert.deepEqual(detectProviders({ HOME: home, PATH: '' }), ['omp']);
});

test('OMP init, TTL override, update, and uninstall round-trip alongside Pi', t => {
  const root = fixture(t);
  const init = spawnSync(process.execPath, [path.resolve('bin/cachetoast.mjs'), 'init', '--provider', 'pi,omp', '--omp-cache-ttl', '30m'], { cwd: root, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  for (const provider of ['omp', 'pi']) {
    assert.match(fs.readFileSync(path.join(root, `.${provider}/extensions/cachetoast.ts`), 'utf8'),
      new RegExp(`runtime/lib/${provider}-extension\\.mjs`));
    handleHook(root, provider, { session_id: 'shared-id', hook_event_name: 'Stop', cache_ttl_guess: '1h' }, { now: 0 });
  }
  assert.deepEqual(update(root).providers, ['pi', 'omp']);
  const status = JSON.parse(runCli(root, ['status']).stdout);
  assert.deepEqual(status.sessions.map(({ provider, cacheTtl, ttlSource }) => [provider, cacheTtl, ttlSource]),
    [['omp', '30m', 'configured'], ['pi', '1h', 'guessed']]);
  assert.equal(runCli(root, ['uninstall']).status, 0);
  assert.deepEqual(fs.readdirSync(root), []);
});

async function ompFixture(t) {
  const root = fixture(t), on = {}, commands = {}, notices = [], editors = [];
  install(root, { providers: ['omp'] });
  const { default: extension } = await import(pathToFileURL(path.join(root, '.cachetoast/runtime/lib/omp-extension.mjs')).href);
  extension({ on: (name, fn) => { on[name] = fn; }, registerCommand: (name, command) => { commands[name] = command; } });
  t.after(() => on.session_shutdown());
  const ctx = {
    cwd: root,
    sessionManager: { getSessionId: () => 's1', getSessionName: () => 'Parser work', getSessionFile: () => '/sessions/s1.jsonl' },
    getContextUsage: () => ({ tokens: 150_000 }), isIdle: () => true,
    ui: { notify: (...args) => notices.push(args), setEditorText: text => editors.push(text), setStatus() {} }
  };
  const key = keyFor('omp', 's1');
  const state = () => readJson(path.join(root, statePath(key)));
  const cold = () => handleHook(root, 'omp', { session_id: 's1', hook_event_name: 'Stop', context_tokens: 150_000, session_name: 'Parser work' }, { now: Date.now() - 600_000 });
  return { root, on, commands, notices, editors, ctx, key, state, cold };
}

test('OMP holds once without Orca and loads a handoff by key in a fresh session', async t => {
  const { root, on, commands, notices, editors, ctx, key, state, cold } = await ompFixture(t);
  cold();
  const prompt = { text: 'Add parser tests', source: 'interactive' };
  ctx.isIdle = () => false;
  assert.equal(on.input(prompt, ctx), undefined);
  ctx.isIdle = () => true;
  assert.equal(on.input({ ...prompt, source: 'extension' }, ctx), undefined);
  assert.equal(notices.length, 0);
  assert.deepEqual(on.input(prompt, ctx), { handled: true });
  assert.match(notices[0][0], new RegExp(`/cachetoast-handoff ${key}`));
  assert.ok(notices[0][0].includes(`node ${cliPath} handoff --key ${key}`));
  assert.deepEqual(editors, [prompt.text]);
  assert.equal(state().orcaSignalError, undefined);
  assert.equal(on.input(prompt, ctx), undefined);
  assert.deepEqual(Object.keys(commands), ['cachetoast-handoff']);

  let name;
  const fresh = { ...ctx, sessionManager: { getSessionId: () => 'fresh', setSessionName: value => { name = value; } } };
  await commands['cachetoast-handoff'].handler(key, fresh);
  assert.equal(name, 'CT - Parser work');
  assert.match(editors.at(-1), /pending continuation request:\nAdd parser tests/);
  assert.equal(editors.at(-1), runCli(root, ['handoff', '--key', key]).stdout);
  await commands['cachetoast-handoff'].handler(keyFor('omp', 'missing'), fresh);
  assert.match(notices.at(-1)[0], /No saved handoff/);
  await commands['cachetoast-handoff'].handler(keyFor('pi', 's1'), fresh);
  assert.match(notices.at(-1)[0], /Use an OMP session key/);

  ctx.newSession = async ({ parentSession, setup }) => {
    assert.equal(parentSession, '/sessions/s1.jsonl');
    await setup(fresh.sessionManager);
    return { cancelled: false };
  };
  await commands['cachetoast-handoff'].handler('', ctx);
  assert.match(editors.at(-1), /Latest user request excerpt:\nAdd parser tests/);
  assert.doesNotMatch(editors.at(-1), /pending continuation request/);
});

test('OMP slash commands leave the idle clock and held prompt intact', async t => {
  const { on, commands, notices, editors, ctx, state, cold } = await ompFixture(t);
  const input = text => on.input({ text, source: 'interactive' }, ctx);
  cold();
  const beforeCommand = state();
  assert.equal(input('/cachetoast-handoff'), undefined);
  assert.equal(input('/help'), undefined);
  assert.deepEqual(state(), beforeCommand);
  assert.deepEqual(notices, []);

  assert.deepEqual(input('Keep the parser tests'), { handled: true });
  const beforeHandoff = state();
  assert.equal(input('/cachetoast-handoff'), undefined);
  ctx.newSession = async ({ setup }) => {
    await setup({ setSessionName() {} });
    return { cancelled: false };
  };
  await commands['cachetoast-handoff'].handler('', ctx);
  assert.deepEqual(state(), beforeHandoff);
  assert.match(editors.at(-1), /pending continuation request:\nKeep the parser tests/);
  assert.doesNotMatch(editors.at(-1), /Latest user request excerpt:\n\/cachetoast-handoff/);
});

test('OMP agent_end records Stop and re-arms the idle timer after the context becomes idle', async t => {
  const { on, ctx, state } = await ompFixture(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  let busy = true, compactions = 0;
  ctx.isIdle = () => !busy;
  ctx.compact = ({ onComplete }) => { compactions++; onComplete(); };

  on.session_start({}, ctx);
  on.agent_start();
  on.agent_end({ messages: [{ role: 'assistant', content: 'Parser ready.' }] }, ctx);
  assert.equal(state(), null);
  busy = false;
  t.mock.timers.tick(1);
  assert.equal(state().evidence.assistant, 'Parser ready.');
  await Promise.resolve();
  await Promise.resolve();
  t.mock.timers.tick(240_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(compactions, 1);
  assert.equal(state().compaction.status, 'succeeded');
});

test('OMP guesses TTL from model capability and retention, with config taking precedence', async t => {
  const { root, on, ctx, state } = await ompFixture(t);
  const prior = process.env.PI_CACHE_RETENTION;
  t.after(() => {
    if (prior === undefined) delete process.env.PI_CACHE_RETENTION;
    else process.env.PI_CACHE_RETENTION = prior;
  });
  const longModel = { compat: { supportsLongCacheRetention: true }, promptCache: { short: 300, long: 3600 } };
  for (const [model, retention, expected] of [
    [undefined, undefined, '5m'],
    [{ ...longModel, compat: {} }, undefined, '5m'],
    [{ ...longModel, promptCache: { short: 300 } }, undefined, '5m'],
    [longModel, undefined, '1h'],
    [longModel, 'short', '5m'],
    [longModel, 'none', '5m'],
    [undefined, 'long', '1h']
  ]) {
    if (retention === undefined) delete process.env.PI_CACHE_RETENTION;
    else process.env.PI_CACHE_RETENTION = retention;
    ctx.model = model;
    on.input({ text: 'Test the parser', source: 'rpc' }, ctx);
    assert.equal(state().guessedTtl, expected);
  }
  write(root, '.cachetoast/local.json', JSON.stringify({ omp: { cacheTtl: '30m' } }));
  assert.deepEqual(ttlChoice(configAt(root), 'omp', state()), { cacheTtl: '30m', ttlSource: 'configured' });
});

for (const [mode, script, error] of [
  ['confirms', 'cat > orca-body\nprintf \'{"ok":true}\\n\'\n'],
  ['fails', 'exit 1\n', 'the CLI exited with status 1'],
  ['times out', 'exec /bin/sleep 30\n', 'the CLI timed out']
]) {
  test(`OMP interactive prompt when Orca ${mode}`, async t => {
    const { root, on, notices, editors, ctx, state, cold } = await ompFixture(t);
    cold();
    const command = path.join(root, 'fake orca');
    write(root, 'fake orca', `#!/bin/sh\n${script}`);
    fs.chmodSync(command, 0o700);
    for (const name of ['ORCA_AGENT_SESSION_ID', 'ORCA_TERMINAL_HANDLE', 'ORCA_CLI_COMMAND']) {
      process.env[name] = name === 'ORCA_CLI_COMMAND' ? command : orcaEnv[name];
      t.after(() => { delete process.env[name]; });
    }
    const result = on.input({ text: orcaDispatch, source: 'interactive' }, ctx);
    assert.equal(notices.length, 1);
    if (error) {
      assert.equal(result, undefined);
      assert.match(notices[0][0], /Cachetoast let this prompt continue/);
      assert.ok(notices[0][0].includes(error));
      assert.deepEqual(editors, []);
      assert.equal(state().orcaSignalError, error);
    } else {
      assert.deepEqual(result, { handled: true });
      assert.deepEqual(editors, [orcaDispatch]);
      const body = fs.readFileSync(path.join(root, 'orca-body'), 'utf8');
      const key = state().heldReceiptKey;
      assert.match(body, /OMP session ID: s1/);
      assert.ok(body.includes(`/cachetoast-handoff ${key}`));
      assert.ok(body.includes(`node ${cliPath} handoff --key ${key}`));
      assert.ok(body.endsWith(orcaDispatch));
      const receipt = runCli(root, ['handoff', '--key', key]);
      assert.equal(receipt.status, 0, receipt.stderr);
      assert.match(receipt.stdout, /pending continuation request:/);
      assert.ok(receipt.stdout.includes(orcaDispatch));
    }
  });
}
