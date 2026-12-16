import { tail } from '../proc';
import { runIn } from '../sandbox';
import type { Agent, AgentConfig, StreamItem, TurnRequest, TurnResult } from '../types';
import { agentEnv, brief } from './shared';

/** Variables that mark "running inside another Claude Code session"; a child must not inherit them. */
const NESTED = [
  'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_PID', 'CLAUDE_AGENT_SDK_VERSION', 'CLAUDE_EFFORT',
];

const WRITE_TOOLS = 'Bash,Read,Edit,Write,NotebookEdit,Glob,Grep,WebFetch,WebSearch';
const READ_TOOLS = 'Bash,Read,Glob,Grep,WebFetch,WebSearch';

/** Set once the exported API key was refused, so every later Claude turn in this process goes straight to the login. */
let keyRefused = false;
/** Set once `--permission-mode auto` was refused. */
let autoRefused = false;

function describeTool(name: string, input: Record<string, unknown>): string {
  const pick = input.command ?? input.file_path ?? input.pattern ?? input.url ?? input.query ?? input.description ?? '';
  return `${name} ${brief(String(pick), 300)}`.trim();
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c) => (typeof c === 'object' && c && 'text' in c ? String((c as { text: unknown }).text) : '')).join('\n');
  }
  return '';
}

/** Claude Code in headless mode: `claude -p --output-format stream-json`. */
export class ClaudeAgent implements Agent {
  constructor(readonly config: AgentConfig) {}

  async run(req: TurnRequest): Promise<TurnResult> {
    const env = agentEnv(this.config, NESTED);
    if (keyRefused) delete env.ANTHROPIC_API_KEY;
    // About the machine, not about this agent: it belongs in the run's notes, not in whichever lane met it first.
    const notice = req.onNotice ?? ((text: string): void => req.onEvent({ t: Date.now(), kind: 'info', text }));
    const first = await this.once(req, env);
    // An exported API key overrides the claude.ai login. When that key cannot pay, use the login.
    const keyProblem = /credit balance is too low|invalid api key|invalid x-api-key/i.test(`${first.error ?? ''} ${first.text}`);
    // Auto mode is the "everything, approved by a safety check" mode. Where the account or CLI lacks it,
    // fall back to edits and shell in the copy.
    if (!first.ok && this.full && !autoRefused && /permission.?mode|auto mode|not (available|enabled|supported)/i.test(first.error ?? '') && !first.text) {
      autoRefused = true;
      notice('Auto permission mode is not available here; Claude continues with file and shell access only.');
      return this.once(req, env);
    }
    if (!first.ok && keyProblem && env.ANTHROPIC_API_KEY && this.config.env?.ANTHROPIC_API_KEY === undefined) {
      // Said once: seats that start together all meet the same refusal.
      if (!keyRefused) {
        const why = /credit balance/i.test(`${first.error ?? ''} ${first.text}`) ? 'has no credit left' : 'was not accepted';
        notice(`The API key set on this machine (ANTHROPIC_API_KEY) ${why}, so Claude is using your claude.ai login instead. Nothing is wrong with the run.`);
      }
      keyRefused = true;
      const withoutKey = { ...env };
      delete withoutKey.ANTHROPIC_API_KEY;
      return this.once(req, withoutKey);
    }
    return first;
  }

  /** Full access: every tool the user's Claude Code has (MCP servers, skills, subagents, web). */
  private get full(): boolean {
    return this.config.access !== 'restricted';
  }

  private async once(req: TurnRequest, env: NodeJS.ProcessEnv): Promise<TurnResult> {
    const args = ['-p', '--output-format', 'stream-json', '--verbose'];
    const model = req.model ?? this.config.model;
    const effort = req.model !== undefined ? req.effort : this.config.effort;
    if (model && model !== 'auto') args.push('--model', model);
    if (effort) args.push('--effort', effort);
    if (req.resume) args.push('--resume', req.resume);
    if (this.full && !autoRefused) {
      args.push('--permission-mode', 'auto');
      if (req.readOnly) args.push('--disallowedTools', 'Edit,Write,NotebookEdit');
    } else if (req.readOnly) args.push('--allowedTools', READ_TOOLS, '--disallowedTools', 'Edit,Write,NotebookEdit');
    else args.push('--permission-mode', 'acceptEdits', '--allowedTools', WRITE_TOOLS);
    // Without this the stream carries thinking blocks with no text in them.
    if (!(this.config.args ?? []).includes('--settings')) args.push('--settings', '{"showThinkingSummaries":true}');
    args.push(...(this.config.args ?? []));

    let sessionId: string | undefined;
    let lastText = '';
    let final: { text: string; isError: boolean; cost: number; input: number; output: number; turns: number } | undefined;
    const emit = (kind: StreamItem['kind'], text: string): void => {
      if (text.trim()) req.onEvent({ t: Date.now(), kind, text });
    };

    const onLine = (line: string): void => {
      if (!line.trim().startsWith('{')) return;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (typeof ev.session_id === 'string') sessionId = ev.session_id;
      const message = ev.message as { content?: unknown } | undefined;
      const blocks = Array.isArray(message?.content) ? (message.content as Record<string, unknown>[]) : [];
      if (ev.type === 'assistant') {
        for (const b of blocks) {
          if (b.type === 'text' && typeof b.text === 'string') {
            lastText = b.text;
            // A refused API key answers with this one line; the retry notice or the failure says it better.
            if (!/^credit balance is too low/i.test(b.text.trim())) emit('text', b.text);
          } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
            emit('thinking', b.thinking);
          } else if (b.type === 'tool_use') {
            emit('tool', describeTool(String(b.name), (b.input ?? {}) as Record<string, unknown>));
          }
        }
      } else if (ev.type === 'user') {
        for (const b of blocks) {
          if (b.type === 'tool_result' && b.is_error) emit('result', 'failed: ' + brief(resultText(b.content), 400));
        }
      } else if (ev.type === 'result') {
        const usage = (ev.usage ?? {}) as Record<string, number>;
        final = {
          text: typeof ev.result === 'string' ? ev.result : '',
          isError: ev.is_error === true || (typeof ev.subtype === 'string' && ev.subtype !== 'success'),
          cost: typeof ev.total_cost_usd === 'number' ? ev.total_cost_usd : 0,
          input: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
          output: usage.output_tokens ?? 0,
          turns: 1,
        };
      }
    };

    const r = await runIn(req.cwd, this.config.command ?? 'claude', args, {
      env,
      input: req.prompt,
      timeoutMs: req.timeoutMs,
      signal: req.signal,
      onStdout: onLine,
    });

    const usage = final ? { inputTokens: final.input, outputTokens: final.output, costUsd: final.cost, turns: 1 } : { turns: 1 };
    if (r.error) return { ok: false, text: '', error: `Could not start "${this.config.command ?? 'claude'}": ${r.error}`, usage };
    if (r.aborted) return { ok: false, text: lastText, sessionId, error: 'stopped', usage };
    if (r.timedOut) return { ok: false, text: lastText, sessionId, error: `timed out after ${Math.round(req.timeoutMs / 1000)} s`, usage };
    if (!final) {
      return { ok: false, text: lastText, sessionId, error: `ended without a result (exit ${r.code}): ${tail(r.stderr, 600).trim()}`, usage };
    }
    if (final.isError) return { ok: false, text: final.text || lastText, sessionId, error: final.text || `error (exit ${r.code})`, usage };
    return { ok: true, text: final.text || lastText, sessionId, usage };
  }
}
