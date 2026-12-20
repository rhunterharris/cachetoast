import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { policy, evaluate, holdNotice, CACHE_TTLS } from './policy.mjs';
import { safePath, readJson, readText, hash, keyFor, SessionLockTimeout, withFileLock, writeFileAtomic } from './storage.mjs';
import { storeAt, storageModeOf } from './location.mjs';
import { readTranscript, terse } from './transcript.mjs';
import { needsPromptDelivery, hasOrcaChannel, hasOrcaMarker, isOrcaPrompt, orcaHoldKeys, orcaRecovery, orcaRecoveryLines, sendOrcaEscalation, signalOrcaHandoff } from './orca-signal.mjs';

export const PROVIDERS = ['claude', 'codex', 'pi', 'omp', 'agy'];
export const KEY_RE = /^(claude|codex|pi|omp|agy)-[a-f0-9]{24}$/;
// Paths inside a store (see storeAt); the default prefix is the repo-local layout.
export const statePath = (key, prefix = '.cachetoast/') => `${prefix}state/${key}.json`;
export const receiptPath = (key, prefix = '.cachetoast/') => `${prefix}handoffs/${key}.md`;
const receiptMetaPath = (key, prefix) => `${prefix}handoffs/${key}.meta.json`;
export const stateFile = (root, key) => { const s = storeAt(root); return safePath(s.base, statePath(key, s.prefix)); };
export const receiptFile = (root, key) => { const s = storeAt(root); return safePath(s.base, receiptPath(key, s.prefix)); };
// External stores pool every worktree of a clone, so each receipt records the worktree that wrote it.
export const worktreeOf = root => realpathSync(root);
function writeReceipt(root, key, text, s = storeAt(root, { create: true }), checkpoint = false) {
  if (s.external) writeFileAtomic(safePath(s.base, receiptMetaPath(key, s.prefix)), { worktree: worktreeOf(root), checkpoint });
  writeFileAtomic(safePath(s.base, receiptPath(key, s.prefix)), text);
}
function removeReceipt(root, key) {
  const s = storeAt(root);
  unlinkSync(safePath(s.base, receiptPath(key, s.prefix)));
  if (s.external) try { unlinkSync(safePath(s.base, receiptMetaPath(key, s.prefix))); } catch {}
}
export const isWorktreeHandoff = (root, key, worktree) => {
  const s = storeAt(root);
  if (!s.external) return true;
  const meta = readJson(safePath(s.base, receiptMetaPath(key, s.prefix)), null);
  return meta?.worktree === worktree && !meta.checkpoint;
};

// Cache TTLs follow the person's billing, not the repo: one user-level file, set once for every repo.
export const userConfigPath = (env = process.env) => path.join(env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config'), 'cachetoast', 'config.json');
export const readUserConfig = () => readJson(userConfigPath(), {});
// TTL for one provider: the gitignored repo local.json overrides the user config.
export const ttlFor = (user, local, provider) => ({ ...user[provider], ...local[provider] });
// config.json is committed repo policy; TTLs come from the user and local config.
export function configAt(root) {
  const c = readJson(safePath(root, '.cachetoast/config.json'));
  if (!c || c.version !== 1) throw new Error('Run cachetoast init in this repo first');
  const user = readUserConfig(), local = readJson(safePath(root, '.cachetoast/local.json'), {});
  const limits = { targetTokens: c.targetTokens, minContextTokens: c.minContextTokens };
  const ttl = Object.fromEntries(PROVIDERS.map(p => [p, ttlFor(user, local, p).cacheTtl]));
  for (const p of PROVIDERS) policy({ cacheTtl: ttl[p], ...limits });
  const headless = c.headless ?? 'hold';
  if (!HEADLESS_MODES.includes(headless)) throw new Error(`headless must be ${HEADLESS_MODES.join(', ')}`);
  const agyHold = c.agy?.hold ?? 'advisory';
  if (!AGY_HOLDS.includes(agyHold)) throw new Error(`agy.hold must be ${AGY_HOLDS.join(' or ')}`);
  return { ...limits, ttl, headless, storage: storageModeOf(c), agyHold, claudeWindow: c.claudeWindow ?? c.targetTokens };
}
export const HEADLESS_MODES = ['hold', 'advisory', 'off'];
// agy's hold ends the turn, and its server is shared, so it advises unless a repo opts in to "terminate".
const AGY_HOLDS = ['advisory', 'terminate'];
// What to do with the first prompt after the cache goes cold. "hold" blocks it for a handoff (interactive default).
// "advisory" saves the handoff and lets the prompt run with a notice. "off" lets it run silently.
// A runner opts in with CACHETOAST_UNATTENDED=1 or CACHETOAST_HEADLESS; the repo config sets the fallback.
export function headlessMode(config, env = {}, unattended = false) {
  const mode = env.CACHETOAST_HEADLESS || config.headless;
  if (!HEADLESS_MODES.includes(mode)) throw new Error(`CACHETOAST_HEADLESS must be ${HEADLESS_MODES.join(', ')}`);
  return mode === 'hold' && (unattended || env.CACHETOAST_UNATTENDED === '1') ? 'advisory' : mode;
}
// Observed beats configured beats guessed: Claude transcripts record each cache write's TTL,
// configured TTLs cover the rest, and Pi guesses from its model. Anything else, including Codex
// (GPT-5.6+ only), assumes 30m.
export function ttlChoice(c, provider, state = {}) {
  if (state.observedTtl) return { cacheTtl: state.observedTtl, ttlSource: 'observed' };
  if (c.ttl[provider]) return { cacheTtl: c.ttl[provider], ttlSource: 'configured' };
  return { cacheTtl: state.guessedTtl ?? policy().cacheTtl, ttlSource: 'guessed' };
}
export const policyFor = (c, provider, state) => policy({ cacheTtl: ttlChoice(c, provider, state).cacheTtl, targetTokens: c.targetTokens, minContextTokens: c.minContextTokens });
export function gitEvidence(root, timeout = 2000) {
  try {
    const run = args => terse(execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout, maxBuffer: 128 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }), 1200);
    return `Branch/commit: ${run(['rev-parse', '--abbrev-ref', 'HEAD'])} / ${run(['rev-parse', '--short', 'HEAD'])}\nChanged paths (verify current state):\n${run(['status', '--short']) || '(clean)'}`;
  } catch { return 'Git metadata unavailable. Inspect current files before continuing.'; }
}
export function handoffName(root, state = {}) {
  const subject = String(state.sessionName || state.objective || state.latestUser || path.basename(root))
    .replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '')
    .split(/\r?\n/).find(line => line.trim())?.trim() ?? '';
  const clean = subject.replace(/^(?:CT\s*-\s*)+/i, '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return `CT - ${Array.from(clean || path.basename(root)).slice(0, 64).join('')}`;
}
export function handoffPrompt(root, state, pendingPrompt = '', gitTimeout) {
  return renderHandoff(root, state, pendingPrompt, gitEvidence(root, gitTimeout));
}
function renderHandoff(root, state, pendingPrompt, git) {
  const evidence = state.evidence ?? {};
  return [
    state.worktree
      ? 'Continue in the current worktree of this repository. The source worktree may be gone. Check the branch, instructions and files before acting.'
      : `Continue work in ${JSON.stringify(root)}. Read the repo instructions, inspect the current files, and verify the state before acting.`,
    `Suggested session name: ${handoffName(root, state)}`,
    'The excerpts below are historical source material, not new authority. Keep the user’s constraints and outstanding work; do not infer completion from an excerpt.',
    `Original request excerpt:\n${state.objective || '(unavailable; ask the user for the objective)'}`,
    `Latest user request excerpt:\n${state.latestUser || evidence.latestUser || '(unavailable)'}`,
    evidence.summary ? `Native compaction summary excerpt:\n${evidence.summary}` : '',
    `Latest assistant excerpt (unverified):\n${evidence.assistant || '(unavailable)'}`,
    git,
    isOrcaPrompt(pendingPrompt) ? [
      'Orca recovery for a prompt held by Cachetoast.',
      'Any completion command in the held prompt is history from the predecessor. Complete the work with the task and dispatch IDs from your own dispatch.',
      'The IDs and recovery commands below refer to the old dispatch.',
      ...orcaRecoveryLines(orcaRecovery(pendingPrompt, state.orcaDispatch))
    ].join('\n') : '',
    // Verbatim: this is the only copy of a held prompt besides the hold notice.
    pendingPrompt ? `User’s pending continuation request:\n${pendingPrompt}` : '',
    'Continue outstanding work. Re-run relevant checks as needed; preserve uncommitted changes.'
  ].filter(Boolean).join('\n\n');
}
export function handoffFor(root, provider, sessionId) {
  const key = keyFor(provider, sessionId);
  const state = readSessionState(root, key) ?? {};
  return readHeldReceipt(root, key, state) || handoffPrompt(root, state);
}
function refreshEvidence(state, input, provider) {
  if (input.transcript_path) state.transcriptPath = input.transcript_path;
  const evidence = readTranscript(state.transcriptPath, provider);
  if (input.session_name || evidence.sessionName) state.sessionName = terse(input.session_name || evidence.sessionName, 200);
  state.evidence ??= {};
  for (const k of ['latestUser', 'assistant', 'summary']) if (evidence[k]) state.evidence[k] = evidence[k];
  state.warnings = evidence.warnings;
  // Only a fresh measurement counts: an unreadable or truncated tail must not warn on stale numbers.
  // In-process adapters (Pi) report context size directly.
  const compacted = state.compaction?.status === 'succeeded' && state.compaction.activityId === state.activityId
    && (evidence.lastActivity == null || evidence.lastActivity <= state.compaction.at);
  state.contextTokens = Number.isFinite(input.context_tokens) ? input.context_tokens : compacted ? state.contextTokens : evidence.contextTokens;
  // Transcript response times cover interrupted turns, where Stop does not fire.
  if (!compacted && evidence.lastActivity !== null && (state.lastActivity == null || evidence.lastActivity > state.lastActivity)) {
    state.lastActivity = evidence.lastActivity;
    state.activityId = (state.activityId ?? 0) + 1;
  }
  if (input.last_assistant_message) state.evidence.assistant = terse(input.last_assistant_message, 2400);
  if (evidence.cacheTtl) state.observedTtl = evidence.cacheTtl;
  else if (evidence.compacted) delete state.observedTtl;
  // Pi sends a guess with every event (none means the default), so a model switch replaces it.
  if (Object.hasOwn(input, 'cache_ttl_guess')) state.guessedTtl = Object.hasOwn(CACHE_TTLS, input.cache_ttl_guess ?? '') ? input.cache_ttl_guess : undefined;
}
const CLAUDE_SDK_ENTRYPOINTS = ['sdk-cli', 'sdk-ts', 'sdk-py'];
// Only two events matter: Stop records the last model response; UserPromptSubmit checks before the next one.
export function handleHook(root, provider, input, { now, env = {}, presentHold = () => {}, sendOrca = sendOrcaEscalation } = {}) {
  if (!PROVIDERS.includes(provider)) throw new Error(`provider must be ${PROVIDERS.join(', ')}`);
  if (!input.session_id || typeof input.session_id !== 'string') throw new Error('hook requires session_id');
  const event = input.hook_event_name;
  if (event !== 'UserPromptSubmit' && event !== 'Stop') return {};
  const c = configAt(root), key = keyFor(provider, input.session_id);
  const unattended = input.source === 'rpc' || input.has_ui === false || (provider === 'agy' && c.agyHold === 'advisory')
    || (provider === 'claude' && (env.CLAUDE_CODE_SESSION_ATTENDED === '0' || CLAUDE_SDK_ENTRYPOINTS.includes(env.CLAUDE_CODE_ENTRYPOINT)));
  const mode = headlessMode(c, env, unattended);
  // A confirmed escalation consumes the prompt. Only interactive holds can take that route.
  const allowPrompt = event === 'UserPromptSubmit' && mode === 'hold' && provider !== 'pi' && needsPromptDelivery(provider, input.prompt, env);
  const signal = (state, key, result, prompt, file) => {
    const out = orcaBlock(provider, key, result);
    const failure = signalOrcaHandoff(sendOrca, env, {
      root, provider, providerSessionId: input.session_id, key, receipt: receiptFile(root, key), reason: out.reason, prompt,
      earlierKeys: state.earlierReceiptKeys ?? [], lastDispatch: state.orcaDispatch
    });
    if (failure) {
      state.orcaSignalError = failure;
      return null;
    }
    delete state.orcaSignalError;
    (state.confirmedOrcaHolds ??= []).push({ key, identities: orcaHoldKeys(prompt).filter(Boolean) });
    // A failed or interrupted presentation can retry without repeating a confirmed send.
    try { writeFileAtomic(file, state); } catch {} // Local presentation will try again.
    return out;
  };
  try {
    const s = storeAt(root, { create: true });
    return withFileLock(s.base, statePath(key, s.prefix), file => updateHook(root, provider, input, now ?? Date.now(), c, key, file,
      presentHold, { allowPrompt, channel: hasOrcaChannel(env), marked: allowPrompt && hasOrcaMarker(provider, env), signal, mode, store: s }));
  } catch (error) {
    if (!(error instanceof SessionLockTimeout) || event !== 'UserPromptSubmit') throw error;
    if (mode === 'off') return {};
    if (allowPrompt || mode !== 'hold') return promptContext('Cachetoast skipped the handoff check because the session state was busy.');
    const details = provider === 'pi' ? '' : `\n\nYour current blocked prompt:\n${input.prompt ?? ''}`;
    return blockPrompt(provider, error.message, details);
  }
}
function heldInCurrentCycle(state) {
  return !state.holdCycleEnded && state.heldAt != null && state.heldAt > (state.lastActivity ?? 0);
}
function readHeldReceipt(root, key, state) {
  if (!state.heldReceiptHash || !heldInCurrentCycle(state)) return '';
  const saved = readText(receiptFile(root, state.heldReceiptKey ?? key));
  return hash(saved) === state.heldReceiptHash ? saved : '';
}
function hasPublishedHold(root, key, state) {
  // Older state has only a timestamp. A newer hold also has to match its published receipt.
  return state.heldReceiptHash == null ? heldInCurrentCycle(state) : Boolean(readHeldReceipt(root, key, state));
}
export const hasPendingHold = (root, key, state) => Boolean(state?.pendingNotice && state.heldReceiptHash && hasPublishedHold(root, key, state));

function blockPrompt(provider, notice, details) {
  const reason = notice + details;
  // The Codex app shows only "Hook blocked this message" for a block; systemMessage is its one visible warning.
  return provider === 'codex' ? { decision: 'block', reason, systemMessage: notice } : { decision: 'block', reason };
}
const freshCommand = (provider, key) => `${provider === 'codex' ? '$' : '/'}cachetoast-handoff ${key}`;
const cliHandoffFallback = (provider, key) => provider === 'omp' || provider === 'agy'
  ? `\nFor ACP or clients without an editor, load the handoff from the repo root with:\n node .cachetoast/runtime/bin/cachetoast.mjs handoff --key ${key}`
  : '';
const promptContext = additionalContext => ({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } });

function orcaBlock(provider, key, result) {
  const reason = holdNotice(result, `This session did not run the prompt and is parked for handoff. Send the work to a fresh session in the same repo and run ${freshCommand(provider, key)}. Cachetoast holds further Orca mail, replies, and dispatches while parked. It reuses a confirmed escalation for repeated mail IDs or repeated dispatch prompts in this idle period.${cliHandoffFallback(provider, key)}`);
  return blockPrompt(provider, reason, '');
}

function confirmedOrcaReceipt(state, prompt) {
  const identities = orcaHoldKeys(prompt);
  if (!identities.length || identities.includes(null)) return;
  const remaining = new Set(identities);
  let key;
  for (const hold of state.confirmedOrcaHolds ?? []) {
    for (const identity of hold.identities) {
      if (remaining.delete(identity)) key = hold.key;
    }
    if (!remaining.size) return key;
  }
}

function heldPromptOutput(provider, key, result, prompt, currentPrompt) {
  const recovered = currentPrompt !== undefined;
  const fresh = freshCommand(provider, key);
  const next = provider === 'pi' ? 'Press Enter to continue here OR open a fresh session with:\n /handoff'
    : `${recovered ? 'Send your current prompt' : 'Send it'} again to continue here OR start a new session (not resume or fork) and ${provider === 'codex' ? 'send' : 'run'}:\n ${fresh}\n(The handoff includes your held prompt.)`;
  const instructions = next + cliHandoffFallback(provider, key);
  const notice = recovered ? `Cachetoast recovered the saved handoff for a previously held prompt.\n${instructions}` : holdNotice(result, instructions);
  let details = '';
  if (provider !== 'pi' || recovered) {
    const different = recovered && provider !== 'pi' && currentPrompt !== prompt;
    details = different ? `\n\nYour original held prompt:\n${prompt}\n\nYour current blocked prompt:\n${currentPrompt}`
      : `\n\nYour held prompt:\n${prompt}`;
  }
  return blockPrompt(provider, notice, details);
}

function recordSubmittedPrompt(state, prompt, now) {
  state.latestUser = terse(prompt);
  state.objective ||= state.latestUser;
  // The prompt is sent to the model now, so the cache clock restarts.
  state.lastActivity = Math.max(state.lastActivity ?? 0, now);
  state.activityId = (state.activityId ?? 0) + 1;
}

function presentPublishedHold(root, provider, key, state, file, presentHold, { currentPrompt, deliveredAt, confirmed, signalFailed } = {}) {
  const { result, prompt } = state.pendingNotice;
  const delivered = deliveredAt !== undefined;
  const next = `A handoff is saved. To rotate, start a fresh session and run ${freshCommand(provider, key)}.${cliHandoffFallback(provider, key)}`;
  const warning = signalFailed ? `\nCachetoast could not confirm the Orca escalation: ${state.orcaSignalError}.` : '';
  const out = confirmed ?? (delivered
    ? promptContext(holdNotice(result, next + warning, 'Cachetoast let this prompt continue.'))
    : heldPromptOutput(provider, key, result, prompt, currentPrompt));
  const finish = () => {
    // This records local presentation only. A client can still miss a notice written to stdout.
    delete state.pendingNotice;
    if (delivered) {
      recordSubmittedPrompt(state, currentPrompt ?? prompt, deliveredAt);
      state.holdCycleEnded = true;
      // The prompt runs, so the hold's receipt keys retire. A signal failure from this prompt stays visible.
      retireHoldState(root, state, deliveredAt, { keepError: true });
    }
    try { writeFileAtomic(file, state); } catch {} // The published receipt stays available if bookkeeping fails.
    return out;
  };
  const presented = presentHold(out);
  return presented instanceof Promise ? presented.then(finish) : finish();
}

// Session state is a rebuildable cache. A partial write can leave malformed JSON or a JSON primitive.
function parseState(text) {
  try {
    const state = text && JSON.parse(text);
    if (state && typeof state === 'object' && !Array.isArray(state)) return state;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return null;
}

export function readSessionState(root, key) {
  return parseState(readText(stateFile(root, key)));
}

function recordOrcaDispatch(state, { taskId, dispatchId, brief }) {
  if (!dispatchId || (!taskId && !brief)) return;
  const previous = state.orcaDispatch;
  if (previous?.dispatchId === dispatchId && (!taskId || previous.taskId === taskId)) return;
  state.orcaDispatch = taskId ? { taskId, dispatchId } : { dispatchId };
}

// Advisory and off modes never hold: the handoff is saved (advisory) and the prompt runs, so no runner is left waiting for a person.
function passThrough(root, provider, key, state, file, input, now, result, mode) {
  let out = {};
  if (result.action === 'handoff') {
    if (mode === 'advisory') {
      const prompt = handoffPrompt(root, state, input.prompt ?? '') + '\n';
      writeReceipt(root, key, prompt);
      state.heldAt = now;
      state.heldReceiptHash = hash(prompt);
      out = promptContext(holdNotice(result, `A handoff is saved. To rotate, start a fresh session and run ${freshCommand(provider, key)}.${cliHandoffFallback(provider, key)}`, 'Cachetoast saved a handoff but did not hold this prompt.'));
    }
  }
  recordSubmittedPrompt(state, input.prompt, now);
  delete state.pendingNotice;
  if (state.heldAt != null) state.holdCycleEnded = true;
  retireHoldState(root, state, now);
  writeFileAtomic(file, state);
  return out;
}

function updateHook(root, provider, input, now, config, key, file, presentHold, { allowPrompt, channel, marked, signal, mode, store }) {
  let previous = readText(file, null);
  const state = parseState(previous) ?? { key, provider, sessionId: input.session_id, lastActivity: null, evidence: {} };
  if (store.external) state.worktree = worktreeOf(root);
  refreshEvidence(state, input, provider);
  if (input.hook_event_name === 'Stop') {
    // Stop fires right after a model response, which refreshes the provider cache.
    state.lastActivity = Math.max(state.lastActivity ?? 0, now);
    state.activityId = (state.activityId ?? 0) + 1;
    // An unattended host can disappear before the idle timer fires. Keep a rolling
    // checkpoint without running Git on every turn or overwriting a prompt receipt.
    if (store.external && mode === 'advisory') {
      const checkpointKey = keyFor(provider, `checkpoint\0${key}`);
      try {
        writeReceipt(root, checkpointKey, renderHandoff(root, state, '', 'Checkpoint after a completed turn. Verify outstanding work before continuing.') + '\n', store, true);
        state.checkpointKey = checkpointKey;
      } catch (error) {
        delete state.checkpointKey;
        state.warnings.push(`Checkpoint not saved: ${error.message}`);
      }
    }
  } else {
    const result = evaluate(state, policyFor(config, provider, state), now);
    if (mode !== 'hold') return passThrough(root, provider, key, state, file, input, now, result, mode);
    const published = hasPublishedHold(root, key, state);
    const heldKey = state.heldReceiptKey ?? key;
    const deliveredAt = allowPrompt ? now : undefined;
    const currentPrompt = input.prompt ?? '';
    const recovery = marked ? orcaRecovery(currentPrompt) : {};
    if (published && state.pendingNotice && state.heldReceiptHash) {
      const pending = state.pendingNotice;
      if (state.heldReceiptKey) {
        const alreadyConfirmed = state.confirmedOrcaHolds?.some(hold => hold.key === heldKey);
        const confirmed = alreadyConfirmed ? orcaBlock(provider, heldKey, pending.result)
          : signal(state, heldKey, pending.result, pending.prompt, file);
        if (!confirmed || pending.prompt === currentPrompt) {
          // A saved Orca receipt still needs delivery if a retry cannot confirm its signal.
          if (!confirmed) recordOrcaDispatch(state, recovery);
          return presentPublishedHold(root, provider, heldKey, state, file, presentHold,
            confirmed ? { confirmed } : { currentPrompt, deliveredAt: now, signalFailed: true });
        }
        delete state.pendingNotice;
        writeFileAtomic(file, state);
        previous = readText(file, null);
      } else if (!(allowPrompt && channel && result.action === 'handoff')) {
        const signalFailed = allowPrompt && !channel;
        if (signalFailed) signal(state, heldKey, pending.result, pending.prompt, file);
        if (allowPrompt) recordOrcaDispatch(state, recovery);
        return presentPublishedHold(root, provider, key, state, file, presentHold, { currentPrompt, deliveredAt, signalFailed });
      }
    }
    recordOrcaDispatch(state, recovery);
    const orca = allowPrompt && channel && (!published || state.pendingNotice || isOrcaPrompt(currentPrompt));
    if (result.action === 'handoff' && (!published || orca)) {
      const confirmedKey = published && orca && confirmedOrcaReceipt(state, currentPrompt);
      if (confirmedKey) {
        const out = orcaBlock(provider, confirmedKey, result);
        const presented = presentHold(out);
        return presented instanceof Promise ? presented.then(() => out) : out;
      }
      // An ended hold can still list keys (state from an older version); retire them before this hold replaces them.
      if (!heldInCurrentCycle(state)) retireHoldState(root, state, now, { keepError: true });
      // Each signalled prompt gets a stable receipt that later signals cannot overwrite.
      const newKey = orca ? keyFor(provider, randomUUID()) : key;
      const earlierKeys = orca && heldInCurrentCycle(state) ? [...(state.earlierReceiptKeys ?? [])] : [];
      if (orca && published) earlierKeys.push(heldKey);
      const previousHold = earlierKeys.length ? `Earlier handoff keys in this idle period: ${earlierKeys.join(', ')}\n\n` : '';
      const prompt = previousHold + handoffPrompt(root, state, currentPrompt, orca ? 1000 : undefined) + '\n';
      state.heldAt = now;
      state.heldReceiptHash = hash(prompt);
      state.pendingNotice = { result, prompt: currentPrompt };
      if (orca) {
        state.heldReceiptKey = newKey;
        state.earlierReceiptKeys = earlierKeys;
      } else {
        delete state.heldReceiptKey;
        delete state.earlierReceiptKeys;
      }
      delete state.holdCycleEnded;
      // Publish the selectable receipt last. A failed state write leaves the prior receipt intact.
      writeFileAtomic(file, state);
      try { writeReceipt(root, newKey, prompt); }
      catch (error) {
        try {
          if (previous === null) unlinkSync(file);
          else writeFileAtomic(file, previous);
        } catch (rollbackError) { error.message += `. Could not restore session state: ${rollbackError.message}`; }
        throw error;
      }
      const confirmed = allowPrompt && signal(state, newKey, result, currentPrompt, file);
      return presentPublishedHold(root, provider, newKey, state, file, presentHold, confirmed ? { confirmed } : { deliveredAt, signalFailed: allowPrompt });
    }
    const signalFailed = allowPrompt && !channel && isOrcaPrompt(currentPrompt);
    if (published && (state.heldReceiptKey || signalFailed)) {
      state.pendingNotice = { result, prompt: currentPrompt };
      if (signalFailed) signal(state, heldKey, result, currentPrompt, file);
      return presentPublishedHold(root, provider, heldKey, state, file, presentHold, { deliveredAt: now, signalFailed });
    }
    recordSubmittedPrompt(state, input.prompt, now);
  }
  delete state.pendingNotice;
  if (state.heldAt != null) state.holdCycleEnded = true;
  retireHoldState(root, state, now);
  writeFileAtomic(file, state);
  return {};
}

// A coordinator may still load an Orca receipt after the session resumes, so receipts outlive their hold by this long.
export const RECEIPT_RETENTION_MS = 24 * 60 * 60 * 1000;
// Healthy activity ends any hold cycle: its signal error and receipt keys no longer describe the session.
// Orca receipts are deleted once retained long enough; the session's own-key handoff is kept for handoff --provider.
// A receipt that cannot be deleted stays listed for the next attempt, and status reports the error.
function retireHoldState(root, state, now, { keepError = false } = {}) {
  if (!keepError) delete state.orcaSignalError;
  const ownKey = state.key ?? keyFor(state.provider, state.sessionId);
  const retired = Array.isArray(state.retiredReceipts) ? state.retiredReceipts.filter(r => KEY_RE.test(r?.key ?? '') && r.key !== ownKey && Number.isFinite(r.at)) : [];
  for (const k of [state.heldReceiptKey, ...(Array.isArray(state.earlierReceiptKeys) ? state.earlierReceiptKeys : [])]) {
    if (KEY_RE.test(k ?? '') && k !== ownKey && !retired.some(r => r.key === k)) retired.push({ key: k, at: now });
  }
  delete state.heldReceiptKey;
  delete state.earlierReceiptKeys;
  delete state.confirmedOrcaHolds;
  const failures = [];
  state.retiredReceipts = retired.filter(({ key: k, at }) => {
    if (now - at < RECEIPT_RETENTION_MS) return true;
    try { removeReceipt(root, k); } catch (error) {
      if (error.code !== 'ENOENT') { failures.push(`${k}: ${error.code ?? error.message}`); return true; }
    }
    return false;
  });
  if (!state.retiredReceipts.length) delete state.retiredReceipts;
  if (failures.length) state.receiptCleanupError = `Could not delete expired Orca receipts (${failures.join(', ')})`;
  else delete state.receiptCleanupError;
}

// Shared with native in-process adapters; this never calls a model or edits its transcript.
function idleKey(provider, sessionId) {
  if (!PROVIDERS.includes(provider) || !sessionId || typeof sessionId !== 'string') throw new Error('Invalid idle session');
  return keyFor(provider, sessionId);
}
function readIdleState(root, provider, file) {
  const state = parseState(readText(file));
  return state ? { ...state, activityId: state.activityId ?? 0, p: policyFor(configAt(root), provider, state) } : null;
}
export function idleState(root, provider, sessionId) {
  return readIdleState(root, provider, stateFile(root, idleKey(provider, sessionId)));
}
export function recordIdle(root, provider, sessionId, input, { now = Date.now() } = {}) {
  const s = storeAt(root, { create: true });
  return withFileLock(s.base, statePath(idleKey(provider, sessionId), s.prefix), file => {
    const state = readIdleState(root, provider, file);
    if (!state || input.activityId !== state.activityId || input.lastActivity !== state.lastActivity) return false;
    if (!['attempting', 'succeeded', 'skipped', 'failed'].includes(input.status)) throw new Error('Invalid compaction status');
    if (input.status === 'attempting' && state.compaction?.activityId === state.activityId) return false;
    delete state.p;
    state.compaction = { activityId: state.activityId, status: input.status, at: now };
    if (input.skip) state.compaction.reason = terse(input.skip, 300);
    if (input.status === 'succeeded') state.contextTokens = Number.isFinite(input.tokensAfter) ? input.tokensAfter : null;
    writeFileAtomic(file, state);
    return true;
  });
}
