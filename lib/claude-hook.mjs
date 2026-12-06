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

export function claudeNeedsPromptDelivery(prompt, env) {
  if (env.CLAUDE_CODE_SESSION_ATTENDED === '0') return true;
  if (typeof prompt !== 'string' || !(env.ORCA_TERMINAL_HANDLE || env.ORCA_STRUCTURED_SESSION === '1' || env.CLAUDE_CODE_ENTRYPOINT === 'orca')) return false;
  const message = prompt.trim();
  // In an existing terminal, Orca puts a typed lead before the pasted dispatch.
  const paste = message.startsWith(dispatchLead) ? message.slice(dispatchLead.length).trimStart() : message;
  const dispatch = paste.replace(/^(?:<pasted_content[^>\r\n]{0,64}>\s*)+/, '');
  if (dispatch.startsWith(dispatchPreamble)) {
    const task = /^=== TASK ===\r?$/m.exec(dispatch);
    const preamble = task && dispatch.slice(0, task.index);
    return Boolean(preamble && sessionId.test(preamble) && /--task-id task_[a-f0-9]+\b/.test(preamble) && /--dispatch-id ctx_[a-f0-9]+\b/.test(preamble));
  }
  return briefPointer.test(dispatch) || mailPointer.test(message) || outstandingMail.test(message);
}

export function claudePromptContext(additionalContext) {
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } };
}
