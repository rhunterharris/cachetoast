// Cachetoast adapter loaded through the managed stub in .omp/extensions.
import { findRoot, registerInProcessAdapter, showHandoff } from './pi-extension.mjs';
import { handoffFor, handoffName, KEY_RE, receiptPath } from './runtime.mjs';
import { readText, safePath } from './storage.mjs';

const ttlGuess = ({ model }) => {
  const retention = process.env.PI_CACHE_RETENTION;
  if (retention === 'long') return '1h';
  if (retention === 'short' || retention === 'none') return '5m';
  return model?.compat?.supportsLongCacheRetention && model.promptCache?.long ? '1h' : '5m';
};

export default function cachetoast(omp) {
  const commandName = 'cachetoast-handoff';
  registerInProcessAdapter(omp, {
    provider: 'omp', commandName, ttlGuess, env: process.env, deferStop: true,
    // OMP emits input before dispatching slash commands.
    skipInput: (event, ctx) => event.text.startsWith('/') || event.source === 'extension' || !ctx.isIdle(),
    handled: { handled: true }
  });
  omp.registerCommand(commandName, {
    description: 'Cachetoast: load a held handoff by key or open a fresh session from this one',
    handler: async (args, ctx) => {
      try {
        const root = findRoot(ctx.cwd);
        if (!root) throw new Error('Cachetoast is not installed in this repo.');
        const key = args.trim();
        if (key && (!KEY_RE.test(key) || !key.startsWith('omp-'))) throw new Error('Use an OMP session key from status.');
        const prompt = key ? readText(safePath(root, receiptPath(key))) : handoffFor(root, 'omp', ctx.sessionManager.getSessionId());
        if (!prompt) throw new Error('No saved handoff for this session yet.');
        const name = handoffName(root, { sessionName: /^Suggested session name: (.+)$/m.exec(prompt)?.[1] });
        if (key) {
          // The coordinator already started this session.
          await ctx.sessionManager.setSessionName?.(name, 'user');
          showHandoff(ctx, prompt);
        } else {
          const result = await ctx.newSession({
            parentSession: ctx.sessionManager.getSessionFile(),
            setup: async manager => { await manager.setSessionName?.(name, 'user'); }
          });
          // OMP's UI binding targets the current editor after the session switch.
          if (!result?.cancelled) showHandoff(ctx, prompt);
        }
      } catch (error) {
        ctx.ui.notify(`Cachetoast could not load the handoff: ${error.message}`, 'warning');
      }
    }
  });
}
