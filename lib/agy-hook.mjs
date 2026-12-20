import fs from 'node:fs';
import path from 'node:path';
import { handleHook } from './runtime.mjs';

// Antigravity CLI (agy) runs lifecycle hooks as shell commands: a JSON payload on stdin, a strict JSON result on stdout.
// One agy server serves every workspace, so a loaded workspace's hooks also run for agents working in other
// directories. This adapter therefore acts only for payloads whose cwd is inside the repo that installed it.
//
// Payload fields used (camelCase): hookEventName, cwd, conversationId, transcriptPath, lastUserInput, invocationNum.
// PreInvocation fires before every model call; only the first call of a turn (invocationNum 0, which protojson
// may omit) is the user's prompt. Output must match agy's schema exactly or agy ignores it and runs the turn.

const advisory = text => ({ injectSteps: [{ systemMessage: { systemMessage: text, metadata: { user_markdown: text } } }] });
const terminate = text => ({ injectSteps: [{ errorMessage: { userMessage: text } }], terminationBehavior: 'terminate' });
// Stop needs a decision; any value other than "continue" lets the agent stop.
const abstainFor = event => event === 'Stop' ? { decision: '' } : {};

const within = (child, parent) => {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

// The nearest Cachetoast install above cwd owns the agent, so a nested install is not also served by its parent.
export function inScope(root, cwd) {
  if (typeof cwd !== 'string' || !cwd || !path.isAbsolute(cwd)) return false;
  const ownRoot = fs.realpathSync(root);
  let dir;
  // Another workspace's agent may have a directory that is gone; that is not this repo's concern.
  try { dir = fs.realpathSync(cwd); } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
  if (!within(dir, ownRoot)) return false;
  for (; dir !== ownRoot; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.cachetoast', 'config.json'))) return false;
  }
  return true;
}

// Returns the hook's stdout object. Never blocks on its own failure: errors abstain (the caller reports them).
export function agyHook(root, payload, { env = process.env, now } = {}) {
  const event = payload?.hookEventName;
  const abstain = abstainFor(event);
  if (event !== 'PreInvocation' && event !== 'Stop') return abstain;
  if (!inScope(root, payload.cwd)) return abstain;
  if (typeof payload.conversationId !== 'string' || !payload.conversationId) return abstain;
  const invocation = payload.invocationNum ?? 0;
  if (event === 'PreInvocation' && invocation !== 0) return abstain;
  const out = handleHook(root, 'agy', {
    session_id: payload.conversationId,
    hook_event_name: event === 'Stop' ? 'Stop' : 'UserPromptSubmit',
    prompt: payload.lastUserInput ?? '',
    transcript_path: payload.transcriptPath,
    cwd: payload.cwd
  }, { env, now });
  if (event === 'Stop') return abstain;
  if (out.decision === 'block') return terminate(out.reason);
  const text = out.hookSpecificOutput?.additionalContext ?? out.systemMessage;
  return text ? advisory(text) : abstain;
}
