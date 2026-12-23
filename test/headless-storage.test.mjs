import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { install, uninstall } from '../lib/install.mjs';
import { handleHook, configAt, statePath, stateFile, receiptFile } from '../lib/runtime.mjs';
import { keyFor, readJson, withFileLock } from '../lib/storage.mjs';
import { storeAt } from '../lib/location.mjs';

const tmp = (t, label = 'cachetoast-test-') => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), label)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
// A test gets its own user config and state home, and none of the opt-in variables.
const ENV_NAMES = ['CACHETOAST_UNATTENDED', 'CACHETOAST_HEADLESS', 'CACHETOAST_STATE_DIR', 'XDG_STATE_HOME', 'XDG_CONFIG_HOME',
  'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_ENTRYPOINT', 'ORCA_CLI_COMMAND', 'ORCA_AGENT_SESSION_ID', 'ORCA_TERMINAL_HANDLE', 'ORCA_STRUCTURED_SESSION'];
test.beforeEach(t => {
  const saved = Object.fromEntries(ENV_NAMES.map(name => [name, process.env[name]]));
  for (const name of ENV_NAMES) delete process.env[name];
  process.env.XDG_CONFIG_HOME = tmp(t, 'cachetoast-user-');
  t.after(() => { for (const name of ENV_NAMES) saved[name] === undefined ? delete process.env[name] : process.env[name] = saved[name]; });
});

const MINUTE = 60_000, COLD = 120 * MINUTE;
const write = (root, file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
const claudeUsage = (tokens, at) => JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { content: 'Parser added.', usage: { input_tokens: tokens } } }) + '\n';
const codexUsage = (tokens, at) => JSON.stringify({ type: 'event_msg', timestamp: new Date(at).toISOString(), payload: { type: 'token_count', info: { last_token_usage: { total_tokens: tokens } } } }) + '\n';
// Records a 150k-token session at time 0 for a provider that reads a transcript, or reports context size directly (pi, omp).
function session(root, provider, sessionId = 's1', dir = root) {
  const file = path.join(dir, `${sessionId}.jsonl`);
  if (provider === 'claude') fs.writeFileSync(file, claudeUsage(150_000, 0));
  if (provider === 'codex') fs.writeFileSync(file, codexUsage(150_000, 0));
  const extra = provider === 'claude' || provider === 'codex' ? { transcript_path: file } : { context_tokens: 150_000 };
  const send = (event, now, more = {}, env = {}) => handleHook(root, provider, { session_id: sessionId, cwd: root, hook_event_name: event, ...extra, ...more }, { now, env });
  send('Stop', 0);
  return send;
}

for (const provider of ['claude', 'codex', 'pi', 'omp']) {
  test(`${provider}: a cold prompt is held by default, and a runner opts out of the hold`, t => {
    const held = tmp(t); install(held, { providers: [provider] });
    const out = session(held, provider)('UserPromptSubmit', COLD, { prompt: 'Add unicode support' });
    assert.equal(out.decision, 'block');
    const rpc = session(held, provider, 'rpc')('UserPromptSubmit', COLD, { prompt: 'Add unicode support', source: 'rpc' });
    assert.equal(rpc.decision, undefined);
    assert.match(rpc.hookSpecificOutput.additionalContext, /did not hold/);

    for (const how of ['env', 'config']) {
      const root = tmp(t); install(root, { providers: [provider], ...(how === 'config' && { headless: 'advisory' }) });
      const send = session(root, provider);
      const env = how === 'env' ? { CACHETOAST_UNATTENDED: '1' } : {};
      const key = keyFor(provider, 's1');
      const result = send('UserPromptSubmit', COLD, { prompt: 'Add unicode support' }, env);
      assert.equal(result.decision, undefined, how);
      assert.match(result.hookSpecificOutput.additionalContext, /saved a handoff but did not hold this prompt/, how);
      assert.ok(result.hookSpecificOutput.additionalContext.includes(`cachetoast-handoff ${key}`), how);
      assert.match(fs.readFileSync(receiptFile(root, key), 'utf8'), /Add unicode support/, how);
      const state = readJson(stateFile(root, key));
      // The prompt ran, so the cache clock restarted and nothing is left to present.
      assert.equal(state.lastActivity, COLD, how);
      assert.equal(state.pendingNotice, undefined, how);
      assert.deepEqual(send('UserPromptSubmit', COLD + 1000, { prompt: 'Right away' }, env), {}, how);
    }
  });

  test(`${provider}: CACHETOAST_HEADLESS selects off, hold, or advisory over the repo config`, t => {
    const root = tmp(t); install(root, { providers: [provider], headless: 'advisory' });
    const key = keyFor(provider, 's1'), send = session(root, provider);
    assert.equal(send('UserPromptSubmit', COLD, { prompt: 'a' }, { CACHETOAST_HEADLESS: 'hold' }).decision, 'block');
    send('Stop', 3 * COLD);
    fs.rmSync(receiptFile(root, key));
    assert.deepEqual(send('UserPromptSubmit', 4 * COLD, { prompt: 'b' }, { CACHETOAST_HEADLESS: 'off' }), {});
    assert.equal(fs.existsSync(receiptFile(root, key)), false);
    assert.equal(readJson(stateFile(root, key)).lastActivity, 4 * COLD);
    assert.throws(() => send('UserPromptSubmit', 5 * COLD, { prompt: 'c' }, { CACHETOAST_HEADLESS: 'sometimes' }), /CACHETOAST_HEADLESS must be/);
  });
}

// "off" means Cachetoast does nothing at a cold prompt, even where Orca escalation or unattended Claude Code would otherwise apply.
const ORCA_PROMPT = 'You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running `orca orchestration brief --dispatch ctx_1`, then follow it.';
for (const provider of ['claude', 'codex', 'omp']) {
  for (const how of ['env', 'config']) {
    test(`${provider}: headless off from ${how} takes no Orca action, writes no receipt, and never blocks`, t => {
      const root = tmp(t); install(root, { providers: [provider], ...(how === 'config' && { headless: 'off' }) });
      const sent = [];
      const sendOrca = message => { sent.push(message); return ''; };
      const envs = [
        { ORCA_CLI_COMMAND: '/synthetic/orca', ORCA_AGENT_SESSION_ID: '00000000-0000-0000-0000-000000000001', ORCA_TERMINAL_HANDLE: 'term_1', prompt: ORCA_PROMPT },
        ...(provider === 'claude' ? [{ CLAUDE_CODE_SESSION_ATTENDED: '0', prompt: 'Add unicode support' }] : [])
      ];
      envs.forEach(({ prompt, ...env }, i) => {
        // Use a fresh cold session per case so an earlier pass-through does not warm the clock.
        const sid = `s${i + 1}`, key = keyFor(provider, sid);
        session(root, provider, sid);
        const extra = provider === 'omp' ? { context_tokens: 150_000 } : { transcript_path: path.join(root, `${sid}.jsonl`) };
        const out = handleHook(root, provider, { session_id: sid, cwd: root, hook_event_name: 'UserPromptSubmit', prompt, ...extra },
          { now: COLD, env: { ...env, ...(how === 'env' && { CACHETOAST_HEADLESS: 'off' }) }, sendOrca });
        assert.deepEqual(out, {}, JSON.stringify(env));
        assert.equal(fs.existsSync(receiptFile(root, key)), false, JSON.stringify(env));
        assert.equal(readJson(stateFile(root, key)).orcaSignalError, undefined);
      });
      assert.deepEqual(sent, []);
    });
  }
}

test('headless off returns {} silently when session state lock times out', t => {
  const root = tmp(t); install(root, { providers: ['claude'] });
  session(root, 'claude', 'locked');
  const key = keyFor('claude', 'locked');
  const extra = { transcript_path: path.join(root, 'locked.jsonl') };
  const out = withFileLock(root, statePath(key), () =>
    handleHook(root, 'claude', { session_id: 'locked', cwd: root, hook_event_name: 'UserPromptSubmit', prompt: 'next', ...extra },
      { now: COLD, env: { CACHETOAST_HEADLESS: 'off', CLAUDE_CODE_SESSION_ATTENDED: '0' } })
  );
  assert.deepEqual(out, {});
  assert.equal(fs.existsSync(receiptFile(root, key)), false);
});

for (const [provider, env] of [
  ['claude', { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }],
  ['claude', { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' }],
  ['claude', { CLAUDE_CODE_ENTRYPOINT: 'sdk-py' }],
  ['claude', { CLAUDE_CODE_SESSION_ATTENDED: '0' }],
  ['codex', { CACHETOAST_UNATTENDED: '1' }]
]) {
  test(`${provider}: ${JSON.stringify(env)} advises after 120 minutes idle at 300K`, t => {
    const root = tmp(t);
    install(root, { providers: [provider] });
    const transcript_path = path.join(root, 'session.jsonl');
    fs.writeFileSync(transcript_path, (provider === 'claude' ? claudeUsage : codexUsage)(300_000, 0));
    const out = handleHook(root, provider, {
      session_id: 'cold', hook_event_name: 'UserPromptSubmit', prompt: 'Continue the task', transcript_path
    }, { now: COLD, env });
    assert.equal(out.decision, undefined);
    assert.match(out.hookSpecificOutput.additionalContext, /saved a handoff but did not hold this prompt/);
    assert.match(fs.readFileSync(receiptFile(root, keyFor(provider, 'cold')), 'utf8'), /Continue the task/);
  });
}

test('the hook CLI honors CACHETOAST_UNATTENDED and leaves the default hold alone', t => {
  const root = tmp(t); install(root, { providers: ['claude'] });
  const file = path.join(root, 's1.jsonl');
  fs.writeFileSync(file, claudeUsage(150_000, Date.now() - COLD));
  const run = env => JSON.parse(spawnSync(process.execPath, [path.join(root, '.cachetoast/runtime/bin/cachetoast.mjs'), 'hook', '--provider', 'claude'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, ...env }, input: JSON.stringify({ session_id: 's1', cwd: root, hook_event_name: 'UserPromptSubmit', prompt: 'next', transcript_path: file })
  }).stdout);
  const unattended = run({ CACHETOAST_UNATTENDED: '1' });
  assert.equal(unattended.decision, undefined);
  assert.match(unattended.hookSpecificOutput.additionalContext, /did not hold this prompt/);
  // The same session is warm now, so make it cold again before checking the default.
  fs.writeFileSync(file, claudeUsage(150_000, Date.now() - COLD));
  fs.rmSync(path.join(root, '.cachetoast/state'), { recursive: true });
  assert.equal(run({}).decision, 'block');
});

test('init and update keep storage and headless policy, and reject unknown values', t => {
  const root = tmp(t);
  install(root, { providers: ['claude'] });
  assert.equal(configAt(root).headless, 'hold');
  assert.equal(configAt(root).storage, 'local');
  install(root, { providers: ['claude'], storage: 'external', headless: 'advisory' });
  install(root, { providers: ['claude'] });
  assert.equal(readJson(path.join(root, '.cachetoast/config.json')).storage, 'external');
  assert.equal(readJson(path.join(root, '.cachetoast/config.json')).headless, 'advisory');
  assert.throws(() => install(root, { providers: ['claude'], storage: 'cloud' }), /storage must be local or external/);
  assert.throws(() => install(root, { providers: ['claude'], headless: 'never' }), /headless must be hold, advisory, off/);
});

// OMP in-process adapter, with a stand-in for the host's extension API.
async function ompHarness(t) {
  const root = tmp(t), on = {}, notices = [], editors = [];
  install(root, { providers: ['omp'] });
  const { default: extension } = await import(pathToFileURL(path.join(root, '.cachetoast/runtime/lib/omp-extension.mjs')).href);
  extension({ on: (name, fn) => { on[name] = fn; }, registerCommand() {} });
  t.after(() => on.session_shutdown());
  const ctx = {
    cwd: root, isIdle: () => true, getContextUsage: () => ({ tokens: 150_000 }),
    sessionManager: { getSessionId: () => 's1', getSessionName: () => 'Parser work', getSessionFile: () => '/sessions/s1.jsonl' },
    ui: { notify: (...args) => notices.push(args), setEditorText: text => editors.push(text), setStatus() {} }
  };
  const cold = () => handleHook(root, 'omp', { session_id: 's1', hook_event_name: 'Stop', context_tokens: 150_000 }, { now: Date.now() - COLD });
  return { root, on, notices, editors, ctx, cold };
}

test('OMP RPC cannot consume an automated wake even with a UI, hold override and Orca route', async t => {
  const { on, ctx, cold, editors, notices } = await ompHarness(t);
  cold();
  ctx.hasUI = true;
  process.env.CACHETOAST_HEADLESS = 'hold';
  process.env.ORCA_AGENT_SESSION_ID = 's1';
  process.env.ORCA_CLI_COMMAND = '/synthetic/orca';
  assert.equal(on.input({ text: ORCA_PROMPT, source: 'rpc' }, ctx), undefined);
  assert.deepEqual(editors, []);
  assert.match(notices[0][0], /saved a handoff but did not hold/);
  assert.equal(on.before_agent_start({}, ctx), undefined);
});

test('advisory delivery bypasses escalation even if the coordinator would confirm', t => {
  const root = tmp(t);
  install(root, { providers: ['omp'], headless: 'advisory' });
  session(root, 'omp');
  const env = { ORCA_AGENT_SESSION_ID: 's1', ORCA_CLI_COMMAND: '/synthetic/orca' };
  let sends = 0;
  const result = handleHook(root, 'omp', {
    session_id: 's1', hook_event_name: 'UserPromptSubmit', context_tokens: 150_000, prompt: ORCA_PROMPT
  }, { now: COLD, env, sendOrca: () => { sends++; return ''; } });
  assert.equal(sends, 0);
  assert.equal(result.decision, undefined);
  assert.match(result.hookSpecificOutput.additionalContext, /did not hold/);
});

test('OMP with no UI hands the advisory to the next turn instead of a silent notify', async t => {
  const { root, on, notices, ctx, cold } = await ompHarness(t);
  cold();
  ctx.hasUI = false;
  const stderr = [];
  const write = process.stderr.write;
  process.stderr.write = chunk => { stderr.push(String(chunk)); return true; };
  let result;
  try { result = on.input({ text: 'Add parser tests', source: 'interactive' }, ctx); } finally { process.stderr.write = write; }
  assert.equal(result, undefined);
  assert.deepEqual(notices, []);
  assert.match(stderr.join(''), /did not hold this prompt/);
  const injected = on.before_agent_start({ prompt: 'Add parser tests' }, ctx);
  assert.equal(injected.message.customType, 'cachetoast-advisory');
  assert.match(injected.message.content, /did not hold this prompt/);
  assert.equal(on.before_agent_start({ prompt: 'Add parser tests' }, ctx), undefined, 'delivered once');
  assert.match(fs.readFileSync(receiptFile(root, keyFor('omp', 's1')), 'utf8'), /Add parser tests/);
});

test('OMP with a UI shows the advisory as a notice and has nothing to inject', async t => {
  const { on, notices, ctx, cold } = await ompHarness(t);
  process.env.CACHETOAST_UNATTENDED = '1';
  cold();
  ctx.hasUI = true;
  assert.equal(on.input({ text: 'Add parser tests', source: 'interactive' }, ctx), undefined);
  assert.equal(notices.length, 1);
  assert.match(notices[0][0], /did not hold this prompt/);
  assert.equal(on.before_agent_start({}, ctx), undefined);
});

// ---- external storage ----

const cli = (root, env, args, input) => spawnSync(process.execPath, [path.join(root, '.cachetoast/runtime/bin/cachetoast.mjs'), ...args], {
  cwd: root, encoding: 'utf8', input, env: { ...process.env, ...env }
});
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

for (const storage of ['local', 'external']) {
  test(`${storage}: the latest handoff still resolves a separately keyed receipt after the hold ends`, t => {
    process.env.XDG_STATE_HOME = tmp(t);
    for (const end of ['Stop', 'typed prompt', 'unconfirmed']) {
      const root = tmp(t);
      install(root, { providers: ['claude'], storage });
      session(root, 'claude', 'older')('UserPromptSubmit', COLD, { prompt: 'Older task' });
      const send = session(root, 'claude');
      const env = { ORCA_AGENT_SESSION_ID: 's1', ORCA_CLI_COMMAND: '/synthetic/orca' };
      const sendOrca = () => {
        if (end === 'unconfirmed') throw new Error('No confirmation');
        return true;
      };
      handleHook(root, 'claude', {
        session_id: 's1', hook_event_name: 'UserPromptSubmit', transcript_path: path.join(root, 's1.jsonl'), prompt: ORCA_PROMPT
      }, { now: COLD + 1, env, sendOrca });
      if (end === 'Stop') send('Stop', COLD + 2);
      if (end === 'typed prompt') send('UserPromptSubmit', COLD + 2, { prompt: 'Resume here' });
      const state = readJson(stateFile(root, keyFor('claude', 's1')));
      const receipt = receiptFile(root, state.retiredReceipts[0].key);
      ageReceipt(receipt);
      const latest = cli(root, {}, ['handoff', '--provider', 'claude']);
      assert.equal(latest.status, 0, latest.stderr);
      assert.ok(latest.stdout.includes(ORCA_PROMPT), end);
    }
  });
}

test('an external state directory that does not exist yet reads as empty, then is created private on first write', t => {
  const root = tmp(t), state = path.join(tmp(t), 'new', 'state');
  install(root, { providers: ['claude'], storage: 'external' });
  process.env.CACHETOAST_STATE_DIR = state;
  const cloneDir = storeAt(root).dir;
  assert.equal(path.dirname(cloneDir), state);
  assert.match(path.basename(cloneDir), /^[a-f0-9]{24}$/);
  const status = cli(root, {}, ['status']);
  assert.equal(status.status, 0, status.stderr);
  const report = JSON.parse(status.stdout);
  assert.deepEqual([report.sessions, report.handoffs, report.storage], [[], [], { mode: 'external', dir: cloneDir }]);
  assert.equal(fs.existsSync(state), false);
  const latest = cli(root, {}, ['handoff', '--provider', 'claude']);
  assert.match(latest.stderr, /No saved handoff yet/);
  session(root, 'claude', 's1', tmp(t));
  assert.equal(fs.statSync(cloneDir).mode & 0o777, 0o700);
  assert.ok(fs.existsSync(stateFile(root, keyFor('claude', 's1'))));
  assert.equal(fs.existsSync(path.join(root, '.cachetoast/state')), false);
});

test('a symlinked parent of the state directory works, but symlinks inside or at it are refused', t => {
  const root = tmp(t), base = tmp(t), real = path.join(base, 'real');
  fs.mkdirSync(real);
  fs.symlinkSync(real, path.join(base, 'link'));
  install(root, { providers: ['claude'], storage: 'external' });
  process.env.CACHETOAST_STATE_DIR = path.join(base, 'link', 'state');
  const cloneDir = storeAt(root).dir;
  assert.equal(path.dirname(cloneDir), path.join(real, 'state'));
  session(root, 'claude', 's1', tmp(t));
  assert.ok(fs.existsSync(path.join(cloneDir, 'state')), 'state landed in the real directory');

  // A symlink inside the state directory could redirect writes elsewhere.
  const elsewhere = tmp(t);
  fs.rmSync(path.join(cloneDir, 'handoffs'), { recursive: true, force: true });
  fs.symlinkSync(elsewhere, path.join(cloneDir, 'handoffs'));
  const send = session(root, 'claude', 's2', tmp(t));
  assert.throws(() => send('UserPromptSubmit', COLD, { prompt: 'Add unicode support' }), /symlink/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);

  // So could the clone state directory itself or CACHETOAST_STATE_DIR itself.
  fs.rmSync(cloneDir, { recursive: true, force: true });
  fs.symlinkSync(elsewhere, cloneDir);
  assert.throws(() => session(root, 'claude', 's3', tmp(t)), /State directory must not be a symlink/);
  process.env.CACHETOAST_STATE_DIR = path.join(base, 'link');
  assert.throws(() => session(root, 'claude', 's4', tmp(t)), /State directory must not be a symlink/);
});

test('a shared CACHETOAST_STATE_DIR isolates independent Git clones and rejects paths inside any checkout', t => {
  const shared = path.join(tmp(t), 'shared-state'), transcripts = tmp(t);
  const cloneA = path.join(tmp(t), 'clone-a'), cloneB = path.join(tmp(t), 'clone-b');
  for (const dir of [cloneA, cloneB]) {
    fs.mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    install(dir, { providers: ['claude'], storage: 'external' });
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'init');
  }
  const linkedB = path.join(path.dirname(cloneB), 'clone-b-wt');
  git(cloneB, 'worktree', 'add', '-q', linkedB, '-b', 'wt');
  process.env.CACHETOAST_STATE_DIR = shared;

  assert.notEqual(storeAt(cloneA).dir, storeAt(cloneB).dir);
  assert.equal(storeAt(cloneB).dir, storeAt(linkedB).dir);

  const sendA = session(cloneA, 'claude', 'sa', transcripts);
  assert.equal(sendA('UserPromptSubmit', COLD, { prompt: 'Secret prompt from A' }).decision, 'block');
  const keyA = keyFor('claude', 'sa');
  const sendB = session(cloneB, 'claude', 'sb', transcripts);
  assert.equal(sendB('UserPromptSubmit', COLD, { prompt: 'Prompt from B' }).decision, 'block');
  const keyB = keyFor('claude', 'sb');

  // Clone B cannot read Clone A's handoff even by key, and purging A keeps B's state and receipt intact.
  const cross = cli(cloneB, {}, ['handoff', '--key', keyA]);
  assert.notEqual(cross.status, 0);
  const purged = cli(cloneA, {}, ['uninstall', '--purge-state']);
  assert.equal(purged.status, 0, purged.stderr);
  assert.equal(fs.existsSync(receiptFile(cloneA, keyA)), false);
  assert.ok(fs.existsSync(receiptFile(cloneB, keyB)));
  assert.match(cli(cloneB, {}, ['handoff', '--key', keyB]).stdout, /Prompt from B/);

  // Relative overrides, direct in-repo paths, symlinked paths into the checkout, and sibling worktree paths are refused.
  process.env.CACHETOAST_STATE_DIR = 'relative-state';
  assert.throws(() => storeAt(cloneB, { create: true }), /must be an absolute path/);
  assert.equal(fs.existsSync(path.join(cloneB, 'relative-state')), false);

  process.env.CACHETOAST_STATE_DIR = path.join(cloneB, 'in-repo');
  assert.throws(() => storeAt(cloneB, { create: true }), /must be outside the repository/);
  assert.equal(fs.existsSync(path.join(cloneB, 'in-repo')), false);

  const linkToB = path.join(tmp(t), 'link-to-b');
  fs.symlinkSync(cloneB, linkToB);
  process.env.CACHETOAST_STATE_DIR = path.join(linkToB, 'via-symlink');
  assert.throws(() => storeAt(cloneB, { create: true }), /must be outside the repository/);
  assert.equal(fs.existsSync(path.join(cloneB, 'via-symlink')), false);

  process.env.CACHETOAST_STATE_DIR = path.join(linkedB, 'in-sibling-wt');
  assert.throws(() => storeAt(cloneB, { create: true }), /must be outside the repository/);
  assert.equal(fs.existsSync(path.join(linkedB, 'in-sibling-wt')), false);
});

test('a settled RPC turn survives a 10-minute park and worktree removal without a cold wake', async t => {
  const main = tmp(t), worker = path.join(tmp(t), 'worker');
  process.env.XDG_STATE_HOME = tmp(t);
  git(main, 'init', '-q', '-b', 'main');
  install(main, { providers: ['omp'], storage: 'external', cacheTtl: { omp: '1h' } });
  git(main, 'add', '-A');
  git(main, 'commit', '-q', '-m', 'init');
  git(main, 'worktree', 'add', '-q', worker, '-b', 'worker');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  const on = {}, errors = [];
  const { default: extension } = await import(pathToFileURL(path.join(worker, '.cachetoast/runtime/lib/omp-extension.mjs')));
  extension({ on: (name, fn) => { on[name] = fn; }, registerCommand() {} });
  t.after(() => on.session_shutdown());
  const ctx = {
    cwd: worker, isIdle: () => true, hasUI: true, getContextUsage: () => ({ tokens: 150_000 }),
    sessionManager: { getSessionId: () => 'parked' },
    ui: { notify: text => errors.push(text), setStatus() {} }
  };
  const turn = async (text, content) => {
    assert.equal(on.input({ text, source: 'rpc' }, ctx), undefined);
    on.agent_end({ messages: [{ role: 'assistant', content }] }, ctx);
    t.mock.timers.tick(0);
    await new Promise(resolve => setImmediate(resolve));
  };
  await turn('Fix the parser', 'Inspecting tests.');
  const key = readJson(stateFile(worker, keyFor('omp', 'parked'))).checkpointKey;
  await turn('Check unicode', 'Added unicode coverage.');
  t.mock.timers.tick(10 * MINUTE);
  on.session_shutdown();
  assert.deepEqual(errors, []);
  assert.equal(git(worker, 'status', '--porcelain', '--ignored'), '');
  git(main, 'worktree', 'remove', worker);
  const report = JSON.parse(cli(main, {}, ['status']).stdout);
  assert.deepEqual(report.handoffs, [key]);
  assert.equal(report.sessions[0].checkpointKey, key);
  assert.equal(report.sessions[0].heldAt, null);
  assert.equal(report.sessions[0].compaction, null);
  const recovered = cli(main, {}, ['handoff', '--key', key]);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.match(recovered.stdout, /Fix the parser/);
  assert.match(recovered.stdout, /Added unicode coverage/);
  assert.ok(!recovered.stdout.includes(worker));
  assert.notEqual(cli(main, {}, ['handoff', '--provider', 'omp']).status, 0);
});

test('Stop checkpoints are separate from cold receipts and require both external storage and advice', t => {
  process.env.XDG_STATE_HOME = tmp(t);
  for (const [storage, headless] of [['local', 'advisory'], ['external', 'off'], ['external', 'advisory']]) {
    const root = tmp(t);
    install(root, { providers: ['claude'], storage, headless });
    const send = session(root, 'claude');
    const key = keyFor('claude', 's1');
    const checkpoint = readJson(stateFile(root, key)).checkpointKey;
    if (storage === 'local' || headless === 'off') {
      assert.equal(checkpoint, undefined);
      assert.deepEqual(JSON.parse(cli(root, {}, ['status']).stdout).handoffs, []);
      continue;
    }
    assert.notEqual(checkpoint, key);
    assert.match(cli(root, {}, ['handoff', '--provider', 'claude']).stderr, /No saved handoff yet/);
    send('UserPromptSubmit', COLD, { prompt: 'Continue the task' });
    const receipt = fs.readFileSync(receiptFile(root, key), 'utf8');
    ageReceipt(receiptFile(root, key));
    send('Stop', COLD + 1, { last_assistant_message: 'Latest answer' });
    assert.equal(cli(root, {}, ['handoff', '--provider', 'claude']).stdout, receipt);
    assert.match(cli(root, {}, ['handoff', '--key', checkpoint]).stdout, /Latest answer/);
    fs.unlinkSync(receiptFile(root, checkpoint));
    fs.mkdirSync(receiptFile(root, checkpoint));
    send('Stop', 2 * COLD);
    const failed = readJson(stateFile(root, key));
    assert.equal(failed.lastActivity, 2 * COLD);
    assert.match(failed.warnings[0], /Checkpoint not saved/);
  }
});

test('linked worktrees share one external store without writing ignored files, and handoffs stay with their worktree', t => {
  const home = tmp(t), main = path.join(tmp(t), 'main'), transcripts = tmp(t);
  process.env.XDG_STATE_HOME = home;
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  install(main, { providers: ['claude'], storage: 'external' });
  git(main, 'add', '-A');
  git(main, 'commit', '-q', '-m', 'init');
  const other = path.join(path.dirname(main), 'other');
  git(main, 'worktree', 'add', '-q', other, '-b', 'other');
  // A is the linked worktree that gets deleted; B is the main checkout.
  const [a, b] = [other, main];
  const hold = (root, id, prompt) => {
    const send = session(root, 'claude', id, transcripts);
    assert.equal(send('UserPromptSubmit', COLD, { prompt }).decision, 'block');
    return keyFor('claude', id);
  };
  const keyA = hold(a, 'sa', 'Prompt from A');
  ageReceipt(receiptFile(a, keyA));
  const keyB = hold(b, 'sb', 'Prompt from B');
  for (const root of [a, b]) assert.equal(fs.existsSync(path.join(root, '.cachetoast/state')) || fs.existsSync(path.join(root, '.cachetoast/handoffs')), false, root);
  assert.equal(git(a, 'status', '--porcelain', '--ignored').includes('.cachetoast/state'), false);
  assert.equal(receiptFile(a, keyB), receiptFile(b, keyB), 'both worktrees see one store');

  // B's handoff is newer, but A asks for its own.
  assert.match(cli(a, {}, ['handoff', '--provider', 'claude']).stdout, /Prompt from A/);
  assert.match(cli(b, {}, ['handoff', '--provider', 'claude']).stdout, /Prompt from B/);
  const status = JSON.parse(cli(b, {}, ['status']).stdout);
  assert.deepEqual(status.sessions.map(s => s.worktree).sort(), [fs.realpathSync(a), fs.realpathSync(b)].sort());

  // After A's worktree is gone, its handoff is still reachable by key from B.
  const stateA = stateFile(a, keyA), receiptA = receiptFile(a, keyA);
  git(main, 'worktree', 'remove', '--force', a);
  assert.equal(fs.existsSync(a), false);
  const recovered = cli(b, {}, ['handoff', '--key', keyA]);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.match(recovered.stdout, /Prompt from A/);
  assert.equal(cli(b, {}, ['handoff', '--provider', 'claude']).stdout.includes('Prompt from A'), false);

  // Uninstalling in B leaves A's state and handoffs, and B's own, in the shared store.
  uninstall(b);
  assert.ok(fs.existsSync(stateA));
  assert.ok(fs.existsSync(receiptA));
  assert.ok(fs.existsSync(path.join(home, 'cachetoast')));
  assert.equal(keyB.startsWith('claude-'), true);
});
function ageReceipt(file) {
  // Make the next write newer even on filesystems with coarse modification times.
  const past = new Date(Date.now() - 10_000);
  fs.utimesSync(file, past, past);
}

test('uninstall keeps a shared external store unless --purge-state is passed', t => {
  for (const purge of [false, true]) {
    const root = tmp(t), state = path.join(tmp(t), 'state');
    process.env.CACHETOAST_STATE_DIR = state;
    install(root, { providers: ['claude'], storage: 'external' });
    const cloneDir = storeAt(root).dir;
    const send = session(root, 'claude', 's1', tmp(t));
    send('UserPromptSubmit', COLD, { prompt: 'Add unicode support' });
    const key = keyFor('claude', 's1');
    assert.ok(fs.existsSync(receiptFile(root, key)));
    const result = cli(root, {}, ['uninstall', ...(purge ? ['--purge-state'] : [])]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.existsSync(path.join(cloneDir, 'handoffs')), !purge, `purge=${purge}`);
    assert.equal(fs.existsSync(path.join(cloneDir, 'state')), !purge, `purge=${purge}`);
    assert.equal(result.stdout.includes('--purge-state'), !purge);
  }
});

test('the default local layout is unchanged', t => {
  const root = tmp(t); install(root, { providers: ['claude'] });
  const send = session(root, 'claude', 's1', tmp(t));
  send('UserPromptSubmit', COLD, { prompt: 'Add unicode support' });
  const key = keyFor('claude', 's1');
  assert.equal(stateFile(root, key), path.join(root, '.cachetoast/state', `${key}.json`));
  assert.ok(fs.existsSync(path.join(root, '.cachetoast/handoffs', `${key}.md`)));
  assert.equal(fs.existsSync(path.join(root, '.cachetoast/handoffs', `${key}.meta.json`)), false);
  assert.equal(readJson(stateFile(root, key)).worktree, undefined);
  uninstall(root);
  assert.equal(fs.existsSync(path.join(root, '.cachetoast')), false);
});
