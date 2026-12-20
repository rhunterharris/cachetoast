import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { install, uninstall, update } from '../lib/install.mjs';
import { readTranscript } from '../lib/transcript.mjs';
import { keyFor } from '../lib/storage.mjs';

const tmp = (t, label = 'cachetoast-agy-') => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), label)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const ENV_NAMES = ['CACHETOAST_UNATTENDED', 'CACHETOAST_HEADLESS', 'CACHETOAST_STATE_DIR', 'XDG_STATE_HOME', 'XDG_CONFIG_HOME',
  'ORCA_CLI_COMMAND', 'ORCA_AGENT_SESSION_ID', 'ORCA_TERMINAL_HANDLE', 'ORCA_STRUCTURED_SESSION'];
let userConfig;
test.beforeEach(t => {
  const saved = Object.fromEntries(ENV_NAMES.map(name => [name, process.env[name]]));
  for (const name of ENV_NAMES) delete process.env[name];
  process.env.XDG_CONFIG_HOME = userConfig = tmp(t, 'cachetoast-user-');
  t.after(() => { for (const name of ENV_NAMES) saved[name] === undefined ? delete process.env[name] : process.env[name] = saved[name]; });
});

const HOUR = 3_600_000;
const write = (root, file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
const jsonl = records => records.map(r => JSON.stringify(r)).join('\n') + '\n';
const at = ms => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
// A turn the way agy records it: input_tokens is only the uncached part of the request.
// The request is 2000 + 148000 tokens, and the reply adds 500: 150500 in context afterwards.
const cachedTurn = ms => [
  { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: at(ms - 5000), content: '<USER_REQUEST>\nAdd unicode support\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal time\n</ADDITIONAL_METADATA>' },
  { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: at(ms), model: 'm', input_tokens: 2000, cache_read_tokens: 148000, output_tokens: 500, content: 'Parser added.' }
];
const script = root => path.join(root, '.cachetoast/runtime/bin/cachetoast.mjs');
function transcriptIn(root, records = cachedTurn(Date.now() - 3 * HOUR)) {
  const file = path.join(root, 'transcript.jsonl');
  fs.writeFileSync(file, jsonl(records));
  return file;
}
const payload = (root, over = {}) => ({
  hookEventName: 'PreInvocation', conversationId: 'conv-1', cwd: root, invocationNum: 0, lastUserInput: 'Add unicode support',
  transcriptPath: path.join(root, 'transcript.jsonl'), workspacePaths: [root], ...over
});
// Runs the installed hook the way agy does: from the directory holding hooks.json, payload on stdin.
function agy(root, body, env = {}) {
  const run = spawnSync(process.execPath, [script(root), 'hook', '--provider', 'agy'], {
    cwd: path.join(root, '.agents'), encoding: 'utf8', input: typeof body === 'string' ? body : JSON.stringify(body),
    env: { ...process.env, ...env }
  });
  assert.equal(run.status, 0, run.stderr);
  return { out: JSON.parse(run.stdout), stderr: run.stderr };
}
const withHold = (root, hold) => {
  const file = path.join(root, '.cachetoast/config.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), agy: { hold } }, null, 2) + '\n');
};
const coldRepo = t => {
  const root = tmp(t); install(root, { providers: ['agy'] }); transcriptIn(root);
  return root;
};
const receipts = root => fs.existsSync(path.join(root, '.cachetoast/handoffs')) ? fs.readdirSync(path.join(root, '.cachetoast/handoffs')) : [];

test('agy transcripts count cached tokens as context, and a checkpoint resets the measurement', t => {
  const dir = tmp(t), file = path.join(dir, 't.jsonl'), now = Date.now();
  fs.writeFileSync(file, jsonl(cachedTurn(now)));
  const result = readTranscript(file, 'agy');
  // 2000 uncached + 148000 cached + 500 output; counting input_tokens alone would give 2500.
  assert.equal(result.contextTokens, 150_500);
  assert.equal(result.lastActivity, Date.parse(at(now)));
  assert.equal(result.latestUser, 'Add unicode support');
  assert.equal(result.assistant, 'Parser added.');
  fs.appendFileSync(file, jsonl([{ step_index: 2, type: 'CHECKPOINT', created_at: at(now + 1000) }]));
  assert.equal(readTranscript(file, 'agy').contextTokens, null);
  fs.appendFileSync(file, jsonl([{ step_index: 3, type: 'PLANNER_RESPONSE', created_at: at(now + 2000), input_tokens: 9000, cache_read_tokens: 0, output_tokens: 100 }]));
  assert.equal(readTranscript(file, 'agy').contextTokens, 9100);
});

test('a cold prompt gets a non-terminating advisory and a saved handoff, and the receipt is selectable', t => {
  const root = coldRepo(t);
  const { out } = agy(root, payload(root));
  assert.deepEqual(Object.keys(out), ['injectSteps']);
  const message = out.injectSteps[0].systemMessage;
  assert.match(message.systemMessage, /saved a handoff but did not hold this prompt/);
  assert.ok(message.systemMessage.includes(`cachetoast-handoff ${keyFor('agy', 'conv-1')}`));
  assert.equal(message.metadata.user_markdown, message.systemMessage);
  assert.equal(receipts(root).length, 1);
  const handoff = spawnSync(process.execPath, [script(root), 'handoff', '--provider', 'agy'], { cwd: root, encoding: 'utf8' });
  assert.equal(handoff.status, 0, handoff.stderr);
  assert.match(handoff.stdout, /Add unicode support/);
  // The next prompt in the same idle period is not advised again.
  assert.deepEqual(agy(root, payload(root)).out, {});
});

test('only the first model call of a turn is a prompt; Stop and unknown events record or abstain', t => {
  const root = coldRepo(t);
  assert.deepEqual(agy(root, payload(root, { invocationNum: 2 })).out, {});
  assert.equal(receipts(root).length, 0);
  // protojson may omit a zero invocationNum: that is still the first call.
  const first = payload(root); delete first.invocationNum;
  assert.ok(agy(root, first).out.injectSteps);
  assert.deepEqual(agy(root, payload(root, { hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' })).out, { decision: '' });
  assert.deepEqual(agy(root, payload(root, { hookEventName: 'SessionStart' })).out, {});
  const state = JSON.parse(read(root, `.cachetoast/state/${keyFor('agy', 'conv-1')}.json`));
  assert.equal(state.provider, 'agy');
});

test('hold "terminate" is opt-in: it ends the turn once, and unattended runs downgrade it to advice', t => {
  const root = coldRepo(t);
  assert.ok(!('terminationBehavior' in agy(root, payload(root)).out), 'default never terminates');
  fs.rmSync(path.join(root, '.cachetoast/state'), { recursive: true }); fs.rmSync(path.join(root, '.cachetoast/handoffs'), { recursive: true });
  withHold(root, 'terminate');
  const held = agy(root, payload(root)).out;
  assert.equal(held.terminationBehavior, 'terminate');
  assert.match(held.injectSteps[0].errorMessage.userMessage, /Add unicode support/);
  assert.deepEqual(Object.keys(held).sort(), ['injectSteps', 'terminationBehavior']);
  assert.deepEqual(agy(root, payload(root)).out, {}, 'sending the prompt again continues');

  for (const env of [{ CACHETOAST_UNATTENDED: '1' }, { CACHETOAST_HEADLESS: 'advisory' },
    { CACHETOAST_UNATTENDED: '1', CACHETOAST_HEADLESS: 'hold' }]) {
    fs.rmSync(path.join(root, '.cachetoast/state'), { recursive: true }); fs.rmSync(path.join(root, '.cachetoast/handoffs'), { recursive: true });
    const out = agy(root, payload(root), env).out;
    assert.ok(!('terminationBehavior' in out), JSON.stringify(env));
    assert.match(out.injectSteps[0].systemMessage.systemMessage, /did not hold this prompt/);
  }
});

test('an unattended agy run is never terminated by a confirmed Orca prompt', t => {
  const root = coldRepo(t); withHold(root, 'terminate');
  const orca = { ORCA_AGENT_SESSION_ID: 'x', ORCA_TERMINAL_HANDLE: 'term_1', CACHETOAST_UNATTENDED: '1' };
  const out = agy(root, payload(root, { lastUserInput: 'You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running `orca orchestration brief --dispatch ctx_1`, then follow it.' }), orca).out;
  assert.ok(!('terminationBehavior' in out));
});

test('agy Stop saves an external checkpoint even without a following PreInvocation', t => {
  const root = tmp(t);
  process.env.XDG_STATE_HOME = tmp(t);
  install(root, { providers: ['agy'], storage: 'external' });
  transcriptIn(root);
  const { out, stderr } = agy(root, payload(root, { hookEventName: 'Stop' }));
  assert.deepEqual(out, { decision: '' });
  assert.equal(stderr, '');
  const run = (...args) => spawnSync(process.execPath, [script(root), ...args], { cwd: root, encoding: 'utf8' });
  const { checkpointKey } = JSON.parse(run('status').stdout).sessions[0];
  assert.match(checkpointKey, /^agy-/);
  const saved = run('handoff', '--key', checkpointKey);
  assert.equal(saved.status, 0, saved.stderr);
  assert.match(saved.stdout, /Add unicode support/);
  assert.match(saved.stdout, /Parser added/);
  assert.deepEqual(receipts(root), []);
});

test('headless "off" lets the prompt through silently with no receipt', t => {
  const root = coldRepo(t);
  const out = agy(root, payload(root), { CACHETOAST_HEADLESS: 'off' }).out;
  assert.deepEqual(out, {});
  assert.equal(receipts(root).length, 0);
});

test('a hook acts only for payloads from its own repo: a shared agy server runs every workspace hook', t => {
  const a = coldRepo(t), b = coldRepo(t);
  const aOnB = agy(a, payload(b));
  assert.deepEqual(aOnB.out, {});
  assert.equal(fs.existsSync(path.join(a, '.cachetoast/state')), false, 'A recorded nothing for B');
  assert.equal(receipts(a).length, 0);
  assert.ok(agy(b, payload(b)).out.injectSteps, 'B runs once');
  assert.equal(receipts(b).length, 1);
  assert.deepEqual(agy(b, payload(b, { hookEventName: 'Stop' })).out, { decision: '' });
  assert.deepEqual(agy(a, payload(b, { hookEventName: 'Stop' })).out, { decision: '' });
  assert.equal(fs.existsSync(path.join(a, '.cachetoast/state')), false);
});

test('scope is by path components over real paths, from an absolute cwd', t => {
  const base = tmp(t), one = path.join(base, 'repo-1'), ten = path.join(base, 'repo-10');
  fs.mkdirSync(ten); fs.mkdirSync(one);
  install(one, { providers: ['agy'] }); transcriptIn(one);
  fs.mkdirSync(path.join(one, 'src/deep'), { recursive: true });
  const link = path.join(base, 'link'); fs.symlinkSync(one, link);
  for (const cwd of [ten, base, path.join(base, 'repo-1-evil'), 'src', '', null, 42, undefined, path.join(one, '..', 'repo-10')]) {
    const body = payload(one, { cwd }); if (cwd === undefined) delete body.cwd;
    assert.deepEqual(agy(one, body).out, {}, String(cwd));
  }
  assert.equal(receipts(one).length, 0);
  // A subdirectory, and a symlink that resolves into the repo, count as inside.
  assert.ok(agy(one, payload(one, { cwd: path.join(one, 'src/deep') })).out.injectSteps);
  fs.rmSync(path.join(one, '.cachetoast/state'), { recursive: true }); fs.rmSync(path.join(one, '.cachetoast/handoffs'), { recursive: true });
  assert.ok(agy(one, payload(one, { cwd: link })).out.injectSteps);
});

test('a nested install owns its own agents; its parent abstains', t => {
  const parent = coldRepo(t), child = path.join(parent, 'tools/inner');
  fs.mkdirSync(child, { recursive: true });
  install(child, { providers: ['agy'] }); transcriptIn(child);
  assert.deepEqual(agy(parent, payload(child)).out, {});
  assert.equal(receipts(parent).length, 0);
  assert.ok(agy(child, payload(child)).out.injectSteps);
});

test('a failure never blocks the turn and never prints keys agy would reject', t => {
  const root = coldRepo(t);
  assert.deepEqual(agy(root, 'not json').out, {});
  assert.deepEqual(agy(root, JSON.stringify([1])).out, {});
  withHold(root, 'sometimes');
  const bad = agy(root, payload(root));
  assert.deepEqual(bad.out, {});
  assert.match(bad.stderr, /skipped this check.*agy\.hold must be/);
  const stop = agy(root, payload(root, { hookEventName: 'Stop' }));
  assert.deepEqual(stop.out, { decision: '' });
  // A repo that no longer has a config is not installed here.
  fs.rmSync(path.join(root, '.cachetoast/config.json'));
  assert.deepEqual(agy(root, payload(root)).out, {});
});

test('init writes a named hooks group, keeps sibling groups, and uninstall removes only its own', t => {
  const root = tmp(t);
  const siblings = { 'my-guard': { PreToolUse: [{ matcher: 'run_command', hooks: [{ command: './guard.sh' }] }] }, off: { enabled: false } };
  const original = JSON.stringify(siblings, null, 2) + '\n';
  write(root, '.agents/hooks.json', original);
  install(root, { providers: ['agy'] });
  const merged = JSON.parse(read(root, '.agents/hooks.json'));
  assert.deepEqual(Object.keys(merged), ['my-guard', 'off', 'cachetoast']);
  assert.deepEqual(merged['my-guard'], siblings['my-guard']);
  for (const event of ['PreInvocation', 'Stop']) {
    assert.deepEqual(merged.cachetoast[event], [{ type: 'command', command: 'node ../.cachetoast/runtime/bin/cachetoast.mjs hook --provider agy', timeout: 10 }]);
  }
  assert.equal(install(root, { providers: ['agy'] }).changed.length, 0, 'idempotent');
  assert.equal(update(root).changed.length, 0, 'update keeps agy');
  // A sibling edited after install is accepted and survives update and uninstall.
  const edited = { ...JSON.parse(read(root, '.agents/hooks.json')), later: { Stop: [{ command: './later.sh' }] } };
  write(root, '.agents/hooks.json', JSON.stringify(edited, null, 2) + '\n');
  update(root);
  assert.ok(JSON.parse(read(root, '.agents/hooks.json')).later);
  uninstall(root);
  const after = JSON.parse(read(root, '.agents/hooks.json'));
  assert.deepEqual(Object.keys(after), ['my-guard', 'off', 'later']);
  assert.equal(fs.existsSync(path.join(root, '.cachetoast')), false);
});

test('uninstall deletes hooks.json when Cachetoast created it, and refuses an edited cachetoast group', t => {
  const root = tmp(t);
  install(root, { providers: ['agy'] });
  uninstall(root);
  assert.equal(fs.existsSync(path.join(root, '.agents')), false);

  install(root, { providers: ['agy'] });
  const hooks = JSON.parse(read(root, '.agents/hooks.json'));
  hooks.cachetoast.Stop[0].timeout = 99;
  write(root, '.agents/hooks.json', JSON.stringify(hooks));
  assert.throws(() => uninstall(root), /\.agents\/hooks\.json changed since install/);
  assert.throws(() => install(root, { providers: ['agy'] }), /changed since install/);
  assert.equal(JSON.parse(read(root, '.agents/hooks.json')).cachetoast.Stop[0].timeout, 99);

  const other = tmp(t);
  write(other, '.agents/hooks.json', JSON.stringify({ cachetoast: { Stop: [] } }));
  assert.throws(() => install(other, { providers: ['agy'] }), /already has a "cachetoast" hook group/);
  write(other, '.agents/hooks.json', '[]');
  assert.throws(() => install(other, { providers: ['agy'] }), /Invalid hooks object/);
});

test('codex and agy share one handoff skill that names both, and either one alone names only itself', t => {
  const both = tmp(t); install(both, { providers: ['codex', 'agy'] });
  const skill = read(both, '.agents/skills/cachetoast-handoff/SKILL.md');
  assert.match(skill, /\(codex\|agy\)-\[a-f0-9\]\{24\}/);
  assert.match(skill, /handoff --provider PROVIDER/);
  assert.match(skill, /\$cachetoast-handoff or \/cachetoast-handoff/);
  assert.ok(fs.existsSync(path.join(both, '.codex/hooks.json')) && fs.existsSync(path.join(both, '.agents/hooks.json')));
  uninstall(both);
  assert.equal(fs.existsSync(path.join(both, '.agents')), false);

  const only = tmp(t); install(only, { providers: ['agy'] });
  const agyOnly = read(only, '.agents/skills/cachetoast-handoff/SKILL.md');
  assert.match(agyOnly, /handoff --provider agy/);
  assert.doesNotMatch(agyOnly, /codex/i);
});

test('the generated agy files omit machine-specific paths and host names', t => {
  const root = tmp(t); install(root, { providers: ['agy'] });
  const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const home = os.homedir();
  const terms = ['/(?:Users|home)/', String.raw`\b[\w.-]+\.local\b`];
  if (home && home !== path.sep) terms.push(escape(home));
  const banned = new RegExp(terms.join('|'), 'i');
  for (const file of ['.agents/hooks.json', '.agents/skills/cachetoast-handoff/SKILL.md', '.cachetoast/README.md', '.cachetoast/runtime/lib/agy-hook.mjs']) {
    assert.doesNotMatch(read(root, file), banned, file);
  }
});

test('a hostile agy transcript is read in linear time and cannot blind the parser', t => {
  const dir = tmp(t), file = path.join(dir, 't.jsonl'), now = Date.now();
  const hostile = { type: 'USER_INPUT', content: '<USER_REQUEST>' + ' '.repeat(100_000) };
  fs.writeFileSync(file, [JSON.stringify(hostile), 'null', '7', '[1]', '"text"',
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: at(now), input_tokens: 150_000, cache_read_tokens: 'bad', output_tokens: -5 })].join('\n') + '\n');
  const started = performance.now();
  const result = readTranscript(file, 'agy');
  assert.ok(performance.now() - started < 500, 'unclosed tag with a long run of spaces');
  // Null and non-object lines are skipped, and a string or negative count adds nothing.
  assert.equal(result.contextTokens, 150_000);
  assert.equal(result.lastActivity, Date.parse(at(now)));
  assert.deepEqual(result.warnings, []);
  const none = path.join(dir, 'none.jsonl');
  fs.writeFileSync(none, JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: at(now), input_tokens: '9', output_tokens: null }) + '\n');
  assert.equal(readTranscript(none, 'agy').contextTokens, null);
});

test('an agent whose directory no longer exists is not this repo\'s concern and causes no warning', t => {
  const root = coldRepo(t), gone = path.join(tmp(t), 'deleted');
  const result = agy(root, payload(root, { cwd: gone }));
  assert.deepEqual(result.out, {});
  assert.equal(result.stderr, '');
  assert.equal(receipts(root).length, 0);
});

test('init for one of Codex and agy keeps the shared skill naming the other', t => {
  const root = tmp(t);
  install(root, { providers: ['codex', 'agy'] });
  const both = read(root, '.agents/skills/cachetoast-handoff/SKILL.md');
  install(root, { providers: ['agy'] });
  assert.equal(read(root, '.agents/skills/cachetoast-handoff/SKILL.md'), both);
  install(root, { providers: ['codex'] });
  assert.equal(read(root, '.agents/skills/cachetoast-handoff/SKILL.md'), both);
  uninstall(root);
  assert.equal(fs.existsSync(path.join(root, '.agents')), false);
});

test('the README omits machine-specific paths', () => {
  const banned = /\/(?:Users|home)\//i;
  assert.doesNotMatch(fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8'), banned);
});
