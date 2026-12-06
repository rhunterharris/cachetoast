const dispatchPreamble = 'You are working inside Orca, a multi-agent IDE.';
const sessionId = /\borca_session_id:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\b/i;

// Orca's terminal mail pointer can include a run, terminal, or outstanding delivery.
const mailCheck = '(?:orca|orca-dev) orchestration check(?: --run [^\x60\\s]+)?(?: --terminal [^\x60\\s]+)?';
const mailPointer = new RegExp('^You have \\d+ orchestration messages?\\. Run `' + mailCheck + '`\\.$');
const outstandingMail = new RegExp('^You have \\d+ new orchestration messages? after delivery (delivery_[a-z0-9_-]+), which you have not acknowledged\\. If you no longer have it, run `(' + mailCheck + ')` to see it again; once it is handled, run `\\2 --ack \\1`, then `\\2` for the new mail\\.$');

export function claudeNeedsPromptDelivery(prompt, env) {
  if (env.CLAUDE_CODE_SESSION_ATTENDED === '0') return true;
  if (typeof prompt !== 'string' || !(env.ORCA_TERMINAL_HANDLE || env.ORCA_STRUCTURED_SESSION === '1' || env.CLAUDE_CODE_ENTRYPOINT === 'orca')) return false;
  const task = /^=== TASK ===\r?$/m.exec(prompt);
  if (prompt.startsWith(dispatchPreamble) && task) {
    const preamble = prompt.slice(0, task.index);
    return sessionId.test(preamble) && /--task-id task_[a-f0-9]+\b/.test(preamble) && /--dispatch-id ctx_[a-f0-9]+\b/.test(preamble);
  }
  const message = prompt.trim();
  return mailPointer.test(message) || outstandingMail.test(message);
}

export function claudePromptContext(additionalContext) {
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } };
}
