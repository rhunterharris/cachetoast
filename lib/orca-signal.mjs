import { execFileSync } from 'node:child_process';

const providerNames = { claude: 'Claude Code', codex: 'Codex', omp: 'OMP', pi: 'Pi', agy: 'Antigravity CLI' };
const dispatchPreamble = 'You are working inside Orca, a multi-agent IDE.';
const dispatchLead = 'Please carry out this task from my Orca coordinator by following the brief I pasted below.';
const sessionId = /\borca_session_id:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\b/i;
// Orca's brief pointer can append a Windows CLI hint after the instruction.
const briefPointer = /^You are a worker started by Orca, the multi-agent IDE you are running in\. Get your task from Orca by running `?((?:orca(?:-dev|-ide)?) orchestration brief --dispatch (ctx_[A-Za-z0-9_-]+))`?, then follow it\.(?:[ \t]+On Windows, [^\r\n]+)?(?:\s*<\/pasted_content>)*$/;

// Orca's terminal mail pointer can include a run, terminal, or outstanding delivery.
const mailCheck = '(?:orca|orca-dev) orchestration check(?: --run [^\x60\\s]+)?(?: --terminal [^\x60\\s]+)?';
const mailMessages = 'orchestration messages?(?: \\((msg_[A-Za-z0-9_-]+(?:, msg_[A-Za-z0-9_-]+)*)\\))?';
const mailPointer = new RegExp('^You have \\d+ ' + mailMessages + '\\. Run `(' + mailCheck + ')`\\.$');
const outstandingMail = new RegExp('^You have \\d+ new ' + mailMessages + ' after delivery (delivery_[a-z0-9_-]+), which you have not acknowledged\\. If you no longer have it, run `(' + mailCheck + ')` to see it again; once it is handled, run `\\3 --ack \\2`, then `\\3` for the new mail\\.$');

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
  const pointer = briefPointer.exec(dispatch);
  if (pointer) return { dispatchId: pointer[2], brief: pointer[1] };
  // The From header identifies the sender. Recovery uses the receiving session's dispatch.
  // A combined delivery adds an Orca message count before its first header.
  const structuredMail = /^(?:\[Orca: \d+ messages, oldest first; a later message from the same sender may supersede an earlier one\.\]\s*)?──── From: [^\r\n]+ \([\w_]+\) ────\r?\n[\s\S]*^\[Agent mail\. [^\r\n]*\]/m;
  const mail = structuredMail.exec(message);
  const reminder = mailPointer.exec(message);
  const outstanding = outstandingMail.exec(message);
  const check = reminder?.[2] ?? outstanding?.[3];
  if (check) {
    const dispatchId = / --terminal dispatch:(ctx_[A-Za-z0-9_-]+)$/.exec(check)?.[1];
    const ids = reminder?.[1] ?? outstanding?.[1];
    return { dispatchId, check, mailKeys: ids?.split(', ') };
  }
  if (mail?.index === 0) {
    const mailKeys = message.split(/^──── From: [^\r\n]+ \([\w_]+\) ────\r?\n/m).slice(1).map(body => {
      const replies = [...body.matchAll(/^\[Reply: (?:orca|orca-dev) orchestration reply --id (msg_[A-Za-z0-9_-]+) --body '[^\r\n]*\][ \t]*\r?$/gm)];
      // An unidentified message makes the batch ineligible for suppression.
      return replies.length === 1 ? replies[0][1] : null;
    });
    return { mailKeys };
  }
  return null;
}

export function orcaHoldKeys(prompt) {
  const parsed = orcaPrompt(prompt);
  if (!parsed) return [];
  // Only a dispatch or brief pointer identifies the held prompt by dispatch ID.
  if (parsed.taskId) return [`dispatch:${parsed.dispatchId}`];
  if (parsed.brief) return [`brief:${parsed.dispatchId}`];
  return parsed.mailKeys ?? [];
}

const inboxCommand = (mailbox, source) =>
  `${source?.split(' ', 1)[0] ?? 'orca'} orchestration inbox --terminal ${mailbox} --full`;

export function orcaRecovery(prompt, lastDispatch) {
  const parsed = orcaPrompt(prompt);
  if (!parsed) return {};
  const dispatchId = parsed.dispatchId ?? lastDispatch?.dispatchId;
  const taskId = parsed.taskId ?? (dispatchId === lastDispatch?.dispatchId ? lastDispatch?.taskId : undefined);
  const mailbox = dispatchId && `dispatch:${dispatchId}`;
  const check = parsed.check ?? (mailbox && inboxCommand(mailbox, parsed.brief));
  return {
    ...(taskId && { taskId }),
    ...(dispatchId && { dispatchId, mailbox }),
    ...(parsed.brief && { brief: parsed.brief }),
    ...(check && { check })
  };
}

export function orcaRecoveryLines({ taskId, dispatchId, mailbox, brief, check }) {
  const inbox = mailbox && inboxCommand(mailbox, check);
  return [
    taskId && `Old task ID: ${taskId}`,
    dispatchId && `Old dispatch ID: ${dispatchId}`,
    mailbox && `Old dispatch mailbox: ${mailbox}`,
    brief && `Brief pointer: ${brief}`,
    check && `Check command: ${check}`,
    inbox && inbox !== check && `Inbox command: ${inbox}`
  ].filter(Boolean);
}

export const isOrcaPrompt = prompt => orcaPrompt(prompt) !== null;

export const hasOrcaMarker = (provider, env) => Boolean(env.ORCA_AGENT_SESSION_ID || env.ORCA_TERMINAL_HANDLE
  || env.ORCA_STRUCTURED_SESSION === '1' || (provider === 'claude' && env.CLAUDE_CODE_ENTRYPOINT === 'orca'));

export function needsPromptDelivery(provider, prompt, env) {
  if (provider === 'claude' && env.CLAUDE_CODE_SESSION_ATTENDED === '0') return true;
  return hasOrcaMarker(provider, env) && isOrcaPrompt(prompt);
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

export function signalOrcaHandoff(send, env, { root, provider, providerSessionId, key, receipt, reason, prompt, earlierKeys, lastDispatch }) {
  if (!hasOrcaChannel(env)) return 'Orca CLI command or agent session ID is unavailable';
  const { taskId, dispatchId, brief } = orcaPrompt(prompt) ?? {};
  const args = [
    'orchestration', 'send', '--from', `orca_session_id:${env.ORCA_AGENT_SESSION_ID}`,
    '--type', 'escalation', '--subject', 'Blocked: Cachetoast handoff due', '--body-file', '-', '--json'
  ];
  // Mail recovery addresses belong in the body. Keep escalation routing tied to the current session.
  if (taskId) args.push('--task-id', taskId);
  if (taskId || brief) args.push('--dispatch-id', dispatchId);
  const body = [
    reason,
    `Repo root: ${root}`,
    `${providerNames[provider]} session ID: ${providerSessionId}`,
    `Orca terminal handle: ${env.ORCA_TERMINAL_HANDLE || '(unavailable)'}`,
    `Handoff key: ${key}`,
    `Receipt: ${receipt}`,
    ...orcaRecoveryLines(orcaRecovery(prompt, lastDispatch)),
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
