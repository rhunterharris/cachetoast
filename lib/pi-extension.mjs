// Cachetoast adapter for Pi, loaded through the managed stub in .pi/extensions.
// Runs in-process: same policy, state, and handoffs as the Claude/Codex hooks.
import fs from 'node:fs';
import path from 'node:path';
import { handleHook, handoffFor, handoffName, hasPendingHold, configAt, policyFor, readSessionState, idleState, recordIdle } from './runtime.mjs';
import { createIdleCompactor } from './idle.mjs';
import { statusText } from './policy.mjs';
import { keyFor } from './storage.mjs';

export const findRoot = start => {
  let root = path.resolve(start);
  while (!fs.existsSync(path.join(root, '.cachetoast/config.json'))) {
    const parent = path.dirname(root);
    if (parent === root) return null;
    root = parent;
  }
  return root;
};
const messageText = message => typeof message?.content === 'string' ? message.content
  : Array.isArray(message?.content) ? message.content.filter(b => b.type === 'text').map(b => b.text ?? '').join('\n') : '';

// A rough guess mirroring pi-ai: Claude models write 5m, or 1h from Anthropic with PI_CACHE_RETENTION=long.
// Anything else falls back to the 30m default.
const ttlGuess = ({ model } = {}) => model?.provider !== 'anthropic' && !/claude/i.test(model?.id ?? '') ? undefined
  : model.provider === 'anthropic' && process.env.PI_CACHE_RETENTION === 'long' ? '1h' : '5m';

export default function cachetoast(pi) {
  registerInProcessAdapter(pi, {
    provider: 'pi', commandName: 'handoff', ttlGuess,
    skipInput: event => event.source === 'extension' || event.streamingBehavior,
    handled: { action: 'handled' }, continued: { action: 'continue' }
  });
  pi.registerCommand('handoff', {
    description: 'Cachetoast: open a fresh session with a handoff prompt',
    handler: async (_args, ctx) => {
      const root = findRoot(ctx.cwd);
      if (!root) return ctx.ui.notify('Cachetoast is not installed in this repo.', 'warning');
      const prompt = handoffFor(root, 'pi', ctx.sessionManager.getSessionId());
      const sessionName = ctx.sessionManager.getSessionName?.() || /^Suggested session name: (.+)$/m.exec(prompt)?.[1];
      const name = handoffName(root, { sessionName });
      await ctx.newSession({
        parentSession: ctx.sessionManager.getSessionFile(),
        setup: async manager => { manager.appendSessionInfo(name); },
        // Only the replacement ctx is valid here; the prompt is plain data captured above.
        withSession: async next => showHandoff(next, prompt)
      });
    }
  });
}

export function showHandoff(ctx, prompt) {
  ctx.ui.setEditorText(prompt);
  ctx.ui.notify('Cachetoast: review the handoff prompt, then send it.', 'info');
}

export function registerInProcessAdapter(api, { provider, commandName, ttlGuess, skipInput, handled, continued, env = process.env, deferStop }) {
  let lastAssistant = '', compacting = false, compacted = false, timer = null, idle = null, pendingStop, advisory = null, source;
  // Fail open: a Cachetoast error becomes a warning.
  const guarded = (ctx, action) => {
    try {
      const root = findRoot(ctx.cwd);
      return root ? action(root) : undefined;
    } catch (error) { ctx.ui.notify(`Cachetoast skipped this check: ${error.message}`, 'warning'); }
  };
  const hook = (root, ctx, event, extra, options) => handleHook(root, provider, {
    session_id: ctx.sessionManager.getSessionId(), hook_event_name: event, source, has_ui: ctx.hasUI,
    session_name: ctx.sessionManager.getSessionName?.(),
    context_tokens: ctx.getContextUsage()?.tokens ?? undefined, cache_ttl_guess: ttlGuess(ctx), ...extra
  }, { env, ...options });
  const compact = ctx => new Promise((resolve, reject) => {
    if (!ctx.isIdle() || ctx.hasPendingMessages?.() || compacting) return resolve({ skip: 'Session is busy' });
    compacting = true;
    try {
      ctx.compact({
        onComplete: () => {
          compacting = false; compacted = true;
          // Usage can be unavailable immediately after native compaction; success still stands.
          let tokensAfter;
          try { tokensAfter = ctx.getContextUsage()?.tokens; } catch {}
          resolve({ tokensAfter });
        },
        onError: error => { compacting = false; reject(error); }
      });
    } catch (error) { compacting = false; reject(error); }
  });
  const arm = ctx => {
    idle?.cancel();
    guarded(ctx, root => {
      const sessionId = ctx.sessionManager.getSessionId();
      idle = createIdleCompactor({
        read: () => {
          const state = idleState(root, provider, sessionId);
          if (!state || !ctx.isIdle() || ctx.hasPendingMessages?.()) return null;
          return { ...state, contextTokens: ctx.getContextUsage()?.tokens, p: policyFor(configAt(root), provider, { ...state, guessedTtl: ttlGuess(ctx) }) };
        },
        record: (s, status, result) => recordIdle(root, provider, sessionId, { activityId: s.activityId, lastActivity: s.lastActivity, status, ...result }),
        compact: () => compact(ctx), now: Date.now,
        after: (ms, fn) => { const timeout = setTimeout(fn, ms); timeout.unref?.(); return { cancel: () => clearTimeout(timeout) }; },
        onError: error => ctx.ui.notify(`Cachetoast idle compaction skipped: ${error.message}. The handoff remains available.`, 'warning')
      });
      void idle.arm();
    });
  };

  // Footer status, visible before the next prompt; a timer flips it to cold while idle. Errors just clear it.
  const status = ctx => {
    try {
      const root = findRoot(ctx.cwd);
      const key = keyFor(provider, ctx.sessionManager.getSessionId());
      const state = root && ctx.isIdle() ? readSessionState(root, key) : null;
      if (state && hasPendingHold(root, key, state)) return ctx.ui.setStatus('cachetoast', `held prompt saved · /${commandName}`);
      const text = state && statusText({ ...state, contextTokens: ctx.getContextUsage()?.tokens }, policyFor(configAt(root), provider, { ...state, guessedTtl: ttlGuess(ctx) }));
      ctx.ui.setStatus('cachetoast', text ? (text.startsWith('cache cold') ? `${text} · /${commandName}` : text) : undefined);
    } catch { try { ctx.ui.setStatus('cachetoast', undefined); } catch {} }
  };
  api.on('session_start', (_event, ctx) => {
    clearTimeout(pendingStop);
    source = undefined;
    advisory = null;
    lastAssistant = '';
    compacted = false;
    clearInterval(timer);
    timer = setInterval(() => status(ctx), 30_000);
    timer.unref?.();
    status(ctx);
    arm(ctx);
  });
  api.on('session_shutdown', () => {
    clearTimeout(pendingStop);
    clearInterval(timer);
    timer = null;
    idle?.cancel();
  });
  api.on('agent_start', () => {
    clearTimeout(pendingStop);
    idle?.cancel();
    compacted = false;
  });
  api.on('before_agent_start', () => {
    if (advisory === null) return undefined;
    const content = advisory;
    advisory = null;
    return { message: { customType: 'cachetoast-advisory', content, display: false } };
  });
  api.on('input', (event, ctx) => {
    if (provider === 'pi') idle?.cancel();
    let holding = false;
    const presentHold = out => {
      if (out.decision === 'block') {
        ctx.ui.notify(out.reason, 'warning');
        // Keep the current input available even if the saved handoff contains an earlier prompt.
        ctx.ui.setEditorText(event.text);
        holding = true;
      } else if (out.hookSpecificOutput?.additionalContext) {
        const text = out.hookSpecificOutput.additionalContext;
        // Without a UI (for example --mode rpc --no-ui) notify is a silent no-op, so the next turn carries the notice instead.
        if (ctx.hasUI === false) {
          advisory = text;
          process.stderr.write(`cachetoast: ${text}\n`);
        } else ctx.ui.notify(text, 'warning');
      }
    };
    return guarded(ctx, root => {
      if (skipInput(event, ctx)) return continued;
      source = event.source;
      advisory = null;
      if (provider !== 'pi') idle?.cancel();
      let presented = false;
      const out = hook(root, ctx, 'UserPromptSubmit', { prompt: event.text }, {
        presentHold: output => {
          presentHold(output);
          presented = true;
        }
      });
      if (!presented) presentHold(out); // Includes bounded lock contention.
      if (holding) return handled;
      ctx.ui.setStatus('cachetoast', undefined);
      compacted = false;
      return continued;
    }) ?? continued;
  });
  const settle = ctx => guarded(ctx, root => {
    if (compacting || compacted || idle?.isRunning()) return;
    hook(root, ctx, 'Stop', { last_assistant_message: lastAssistant });
    // Native compaction can abort a running turn, so only compact once idle.
    const tokens = ctx.getContextUsage()?.tokens;
    if (!compacting && ctx.isIdle() && Number.isFinite(tokens) && tokens >= configAt(root).targetTokens) {
      idle?.cancel();
      const state = idleState(root, provider, ctx.sessionManager.getSessionId());
      void compact(ctx).then(result => recordIdle(root, provider, state.sessionId, { ...state, status: result.skip ? 'skipped' : 'succeeded', ...result }))
        .catch(error => ctx.ui.notify(`Cachetoast compaction failed: ${error.message}`, 'warning'));
    } else arm(ctx);
    status(ctx);
  });
  api.on('agent_end', (event, ctx) => {
    const last = [...(event.messages ?? [])].reverse().find(m => m.role === 'assistant');
    if (last) lastAssistant = messageText(last);
    if (deferStop) {
      // OMP can still report a streaming turn inside agent_end.
      clearTimeout(pendingStop);
      pendingStop = setTimeout(() => guarded(ctx, () => {
        if (ctx.isIdle()) settle(ctx);
      }), 0);
    }
  });
  if (!deferStop) api.on('agent_settled', (_event, ctx) => settle(ctx));
}
