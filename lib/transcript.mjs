import fs from 'node:fs';

export const terse = (text, max = 1600) => String(text ?? '').replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '').trim().slice(0, max);
const contentText = content => typeof content === 'string' ? content : Array.isArray(content)
  ? content.filter(b => ['text', 'input_text', 'output_text'].includes(b?.type) && typeof b.text === 'string').map(b => b.text).join('\n') : '';
const TAIL_BYTES = 1024 * 1024;

// Reads only the tail: the latest usage, response timestamp, and messages live there.
// Partial/malformed JSONL lines and tool content are ignored.
// Provider transcripts are unstable; these fields are evidence, not a semantic summary.
export function readTranscript(file, provider) {
  const result = { latestUser: '', assistant: '', summary: '', sessionName: '', contextTokens: null, lastActivity: null, cacheTtl: null, warnings: [] };
  if (!file) return result;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('Transcript must be a regular file');
    const length = Math.min(stat.size, TAIL_BYTES), buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, stat.size - length);
    let lines = buffer.toString('utf8').split('\n');
    if (stat.size > length) lines = lines.slice(1);
    let customName = '', aiName = '';
    for (const line of lines) {
      let r; try { r = JSON.parse(line); } catch { continue; }
      if (r === null || typeof r !== 'object' || Array.isArray(r) || r.isSidechain) continue;
      let user = '', assistant = '', summary = '', tokens = null, activity = false, compacted = false;
      if (provider === 'claude') {
        if (r.type === 'custom-title') customName = terse(r.customTitle, 200);
        if (r.type === 'ai-title') aiName = terse(r.aiTitle, 200);
        const m = r.message ?? {};
        if (r.isCompactSummary || (r.type === 'system' && r.subtype === 'compact_boundary')) {
          compacted = true;
          if (r.isCompactSummary) summary = contentText(m.content);
          // A new prefix has no observed retention until its first cache write.
          result.cacheTtl = null;
          result.compacted = true;
        } else if (r.type === 'user' && !r.isMeta) user = contentText(m.content);
        if (r.type === 'assistant') {
          assistant = contentText(m.content);
          const u = m.usage;
          if (u) {
            tokens = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0);
            activity = true;
            // Each cache write records its TTL, so the latest write shows what this session actually gets
            // (1h on Pro/Max, 5m on API keys or usage credits), with no Claude settings read.
            const w = u.cache_creation ?? {};
            if (w.ephemeral_1h_input_tokens > 0) result.cacheTtl = '1h';
            else if (w.ephemeral_5m_input_tokens > 0) result.cacheTtl = '5m';
          }
        }
      } else if (provider === 'agy') {
        // One JSON record per step. input_tokens counts only the uncached part of a request, so the
        // request's size is input + cache_read; adding output_tokens gives the context after the reply.
        if (r.type === 'USER_INPUT') {
          // The request is wrapped, with agy's own metadata after it.
          // Plain string search: a pattern with nested whitespace quantifiers backtracks badly on an unclosed tag.
          const text = String(r.content ?? ''), open = text.indexOf('<USER_REQUEST>');
          const close = open === -1 ? -1 : text.indexOf('</USER_REQUEST>', open + 14);
          user = (close === -1 ? text : text.slice(open + 14, close)).trim();
        }
        if (r.type === 'CHECKPOINT') compacted = true;
        if (r.type === 'PLANNER_RESPONSE') {
          assistant = typeof r.content === 'string' ? r.content : '';
          // Only non-negative numbers count; a string or negative field must not be added to the total.
          const counts = [r.input_tokens, r.cache_read_tokens, r.output_tokens].filter(v => Number.isFinite(v) && v >= 0);
          if (counts.length) {
            tokens = counts.reduce((a, b) => a + b, 0);
            activity = true;
          }
        }
        if (r.created_at !== undefined && r.timestamp === undefined) r.timestamp = r.created_at;
      } else {
        const p = r.payload ?? {};
        if (r.type === 'response_item' && p.type === 'message') {
          if (p.role === 'user') user = contentText(p.content);
          if (p.role === 'assistant') assistant = contentText(p.content);
        }
        if (r.type === 'event_msg' && p.type === 'token_count') {
          tokens = p.info?.last_token_usage?.total_tokens ?? null;
          activity = tokens !== null;
        }
        if (r.type === 'compacted') { compacted = true; summary = contentText(p.message); }
      }
      if (user) result.latestUser = terse(user);
      if (assistant) result.assistant = terse(assistant, 2400);
      if (compacted) {
        // The marker means the old measurement no longer applies, even without summary text.
        result.contextTokens = null;
        result.summary = terse(summary, 3000) || result.summary;
      } else if (Number.isFinite(tokens) && tokens >= 0) result.contextTokens = tokens;
      const ts = Date.parse(r.timestamp);
      if (activity && Number.isFinite(ts)) result.lastActivity = Math.max(result.lastActivity ?? 0, ts);
    }
    result.sessionName = customName || aiName;
  } catch (e) { result.warnings.push(`Transcript unavailable: ${e.message}`); }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return result;
}
