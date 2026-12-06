import { execFileSync } from 'node:child_process';

const dispatchPreamble = 'You are working inside Orca, a multi-agent IDE.';
const dispatchLead = 'Please carry out this task from my Orca coordinator by following the brief I pasted below.';
const sessionId = /\borca_session_id:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\b/i;
// Orca's brief pointer can append a Windows CLI hint after the instruction.
const briefPointer = /^You are a worker started by Orca, the multi-agent IDE you are running in\. Get your task from Orca by running `?(?:orca(?:-dev|-ide)?) orchestration brief --dispatch ctx_[A-Za-z0-9_-]+`?, then follow it\.(?:[ \t]+On Windows, [^\r\n]+)?(?:\s*<\/pasted_content>)*$/;

// Orca's terminal mail pointer can include a run, terminal, or outstanding delivery.
const mailCheck = '(?:orca|orca-dev) orchestration check(?: --run [^\x60\\s]+)?(?: --terminal [^\x60\\s]+)?';
const mailMessages = 'orchestration messages?(?: \\(msg_[A-Za-z0-9_-]+(?:, msg_[A-Za-z0-9_-]+)*\\))?';
const mailPointer = new RegExp('^You have \\d+ ' + mailMessages + '\\. Run `' + mailCheck + '`\\.$');
const outstandingMail = new RegExp('^You have \\d+ new ' + mailMessages + ' after delivery (delivery_[a-z0-9_-]+), which you have not acknowledged\\. If you no longer have it, run `(' + mailCheck + ')` to see it again; once it is handled, run `\\2 --ack \\1`, then `\\2` for the new mail\\.$');

export const hasOrcaChannel = env => Boolean(env.ORCA_CLI_COMMAND && env.ORCA_AGENT_SESSION_ID);

function orcaPrompt(prompt) {
  if (typeof prompt !== 'string') return null;
  const message = prompt.trim();
  // In an existing terminal, Orca puts a typed lead before the pasted dispatch.
  const paste = message.startsWith(dispatchLead) ? message.slice(dispatchLead.length).trimStart() : message;
  const dispatch = paste.replace(/^(?:<pasted_content[^>\r\n]{0,64}>\s*)+/, '');
  if (dispatch.startsWith(dispatchPreamble)) {
    const task = /^=== TASK ===\r?$/m.exec(dispatch);
    const preamble = task && dispatch.slice(0, task.index);
    if (preamble && sessionId.test(preamble)) {
      const taskId = /--task-id (task_[a-f0-9]+)\b/.exec(preamble)?.[1];
      const dispatchId = /--dispatch-id (ctx_[a-f0-9]+)\b/.exec(preamble)?.[1];
      if (taskId && dispatchId) return { taskId, dispatchId };
    }
  }
  if (briefPointer.test(dispatch)) return { dispatchId: /--dispatch (ctx_[A-Za-z0-9_-]+)/.exec(dispatch)[1] };
  // The Orca server wraps one message with a From header and an Agent mail footer.
  // A combined delivery adds an Orca message count before its first header.
  const structuredMail = /^(?:\[Orca: \d+ messages, oldest first; a later message from the same sender may supersede an earlier one\.\]\s*)?──── From: [^\r\n]+ \([\w_]+\) ────\r?\n[\s\S]*^\[Agent mail\. [^\r\n]*\]/m;
  const mail = structuredMail.exec(message);
  if (mailPointer.test(message) || outstandingMail.test(message) || mail?.index === 0) return {};
  return null;
}

export const isOrcaPrompt = prompt => orcaPrompt(prompt) !== null;

export function needsPromptDelivery(provider, prompt, env) {
  if (provider === 'claude' && env.CLAUDE_CODE_SESSION_ATTENDED === '0') return true;
  const marked = env.ORCA_AGENT_SESSION_ID || env.ORCA_TERMINAL_HANDLE || env.ORCA_STRUCTURED_SESSION === '1'
    || (provider === 'claude' && env.CLAUDE_CODE_ENTRYPOINT === 'orca');
  return Boolean(marked && isOrcaPrompt(prompt));
}

export function sendOrcaEscalation({ command, args, body, cwd, env }) {
  const stdout = execFileSync(command, args, {
    input: body, cwd, env, encoding: 'utf8', timeout: 1500, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  try {
    return JSON.parse(stdout)?.ok === true;
  } catch {
    return false;
  }
}

export function signalOrcaHandoff(send, env, { root, provider, providerSessionId, key, receipt, reason, prompt, earlierKeys }) {
  if (!hasOrcaChannel(env)) return 'Orca CLI command or agent session ID is unavailable';
  const { taskId, dispatchId } = orcaPrompt(prompt) ?? {};
  const args = [
    'orchestration', 'send', '--from', `orca_session_id:${env.ORCA_AGENT_SESSION_ID}`,
    '--type', 'escalation', '--subject', 'Blocked: Cachetoast handoff due', '--body-file', '-', '--json'
  ];
  if (taskId) args.push('--task-id', taskId);
  if (dispatchId) args.push('--dispatch-id', dispatchId);
  const body = [
    reason,
    `Repo root: ${root}`,
    `${provider === 'claude' ? 'Claude Code' : 'Codex'} session ID: ${providerSessionId}`,
    `Orca terminal handle: ${env.ORCA_TERMINAL_HANDLE || '(unavailable)'}`,
    `Handoff key: ${key}`,
    `Receipt: ${receipt}`,
    taskId && `Task ID: ${taskId}`,
    dispatchId && `Dispatch ID: ${dispatchId}`,
    earlierKeys.length && `Earlier handoff keys in this idle period: ${earlierKeys.join(', ')}`,
    'Blocked prompt:\n'
  ].filter(Boolean).join('\n');
  const suffix = '\n[Blocked prompt cut in this message. The receipt contains the full prompt and all earlier handoff keys.]';
  const limit = 16 * 1024;
  const full = Buffer.from(body + prompt);
  const bounded = full.length <= limit ? body + prompt
    : full.subarray(0, limit - Buffer.byteLength(suffix) - 3).toString('utf8') + suffix;
  try {
    if (send({ command: env.ORCA_CLI_COMMAND, args, body: bounded, cwd: root, env: { ...process.env, ...env } }) === true) return null;
    return 'the CLI did not return a successful receipt';
  } catch (error) {
    if (error?.code === 'ETIMEDOUT') return 'the CLI timed out';
    if (Number.isInteger(error?.status)) return `the CLI exited with status ${error.status}`;
    if (error?.code === 'ENOENT') return 'the CLI executable was not found';
    return 'the CLI could not complete the send';
  }
}
