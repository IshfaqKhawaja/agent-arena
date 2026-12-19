import * as fs from 'node:fs';
import * as path from 'node:path';
import { tail } from '../proc';
import { runIn } from '../sandbox';
import type { Agent, AgentConfig, StreamItem, TurnRequest, TurnResult } from '../types';
import { agentEnv, brief } from './shared';

/** An API error arrives as JSON inside a string; show its message. */
function errorMessage(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
  try {
    const o = JSON.parse(text) as { error?: { message?: string }; message?: string };
    return o.error?.message ?? o.message ?? text;
  } catch {
    return text;
  }
}

/** Set once a model refused reasoning summaries, so later turns in this process do not ask for them. */
let summaryRefused = false;

/** OpenAI Codex CLI in non-interactive mode: `codex exec --json`. */
export class CodexAgent implements Agent {
  private turn = 0;
  constructor(readonly config: AgentConfig) {}

  async run(req: TurnRequest): Promise<TurnResult> {
    const first = await this.once(req);
    // Reasoning summaries are asked for so the user can follow the thinking. A model without them must still run.
    if (!first.ok && !summaryRefused && /summar/i.test(first.error ?? '') && /reasoning/i.test(first.error ?? '')) {
      summaryRefused = true;
      req.onEvent({ t: Date.now(), kind: 'info', text: 'This model gives no reasoning summaries; continuing without them.' });
      return this.once(req);
    }
    return first;
  }

  private async once(req: TurnRequest): Promise<TurnResult> {
    const lastFile = path.join(req.scratchDir, `${this.config.id}-last-${++this.turn}.txt`);
    fs.mkdirSync(req.scratchDir, { recursive: true });
    fs.rmSync(lastFile, { force: true });

    // `exec resume` has no -s / -C: the sandbox goes in as a config override, the folder as cwd.
    // Full access: Codex with everything it can use when you run it yourself without limits: the GPU,
    // the network, its MCP servers, files outside the project. Its own sandbox would take the GPU away
    // (nvidia-smi cannot reach the driver in it) and stop writes to caches and data folders. The
    // project itself is still protected: Codex works in its own view or copy of it, and after a
    // read-only turn the engine puts back whatever was changed. Restricted: Codex's own sandbox,
    // writes only in the copy, no network.
    const full = this.config.access !== 'restricted';
    const sandbox = full ? 'danger-full-access' : req.readOnly ? 'read-only' : 'workspace-write';
    const args = ['exec'];
    if (req.resume) args.push('resume', req.resume);
    args.push('--json', '--skip-git-repo-check', '-c', `sandbox_mode="${sandbox}"`, '-c', 'approval_policy="never"', '-o', lastFile);
    // The line to the other agents, as an MCP server of this session only.
    if (req.talk) {
      const str = (v: string): string => JSON.stringify(v);
      args.push('-c', `mcp_servers.arena.command=${str(req.talk.command)}`);
      args.push('-c', `mcp_servers.arena.args=[${req.talk.args.map(str).join(', ')}]`);
      const env = Object.entries(req.talk.env);
      if (env.length) args.push('-c', `mcp_servers.arena.env={ ${env.map(([k, v]) => `${k} = ${str(v)}`).join(', ')} }`);
      args.push('-c', 'mcp_servers.arena.default_tools_approval_mode="approve"');
    }
    // One agent per seat unless the run allows more.
    if (this.config.subagents !== true) args.push('-c', 'features.multi_agent=false');
    const model = req.model ?? this.config.model;
    const effort = req.model !== undefined ? req.effort : this.config.effort;
    if (model && model !== 'auto') args.push('-m', model);
    if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
    const extra = this.config.args ?? [];
    if (!summaryRefused && !extra.some((a) => a.includes('model_reasoning_summary'))) args.push('-c', 'model_reasoning_summary="detailed"');
    args.push(...extra, '-');

    let sessionId: string | undefined;
    let lastText = '';
    let failure: string | undefined;
    let input = 0;
    let output = 0;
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
      const item = (ev.item ?? {}) as Record<string, unknown>;
      switch (ev.type) {
        case 'thread.started':
          if (typeof ev.thread_id === 'string') sessionId = ev.thread_id;
          break;
        case 'item.started':
          if (item.type === 'command_execution') emit('tool', brief(String(item.command ?? ''), 300));
          else if (item.type === 'mcp_tool_call') emit('tool', `${String(item.server ?? 'mcp')}.${String(item.tool ?? '')}`);
          else if (item.type === 'web_search') emit('tool', `web search ${brief(String(item.query ?? ''), 200)}`);
          break;
        case 'item.completed':
          if (item.type === 'agent_message' && typeof item.text === 'string') {
            lastText = item.text;
            emit('text', item.text);
          } else if (item.type === 'reasoning' && typeof item.text === 'string') {
            emit('thinking', item.text);
          } else if (item.type === 'command_execution') {
            if (typeof item.exit_code === 'number' && item.exit_code !== 0) {
              emit('result', `exit ${item.exit_code}: ${brief(String(item.aggregated_output ?? ''), 400)}`);
            }
          } else if (item.type === 'file_change') {
            const changes = Array.isArray(item.changes) ? (item.changes as { path?: string; kind?: string }[]) : [];
            emit('tool', 'edit ' + changes.map((c) => `${c.kind ?? ''} ${c.path ?? ''}`.trim()).join(', '));
          } else if (item.type === 'error') {
            // Item-level errors are warnings (unknown model metadata, unsupported tier); the turn goes on.
            emit('info', brief(String(item.message ?? ''), 400));
          }
          break;
        case 'turn.completed': {
          // Totals for the whole thread so far, earlier turns of a resumed one included.
          const u = (ev.usage ?? {}) as Record<string, number>;
          input = Math.max(input, u.input_tokens ?? 0);
          output = Math.max(output, u.output_tokens ?? 0);
          break;
        }
        case 'turn.failed':
          failure = errorMessage((ev.error as { message?: unknown } | undefined)?.message ?? ev.error);
          break;
        case 'error':
          failure = errorMessage(ev.message);
          break;
        default:
          break;
      }
    };

    const r = await runIn(req.cwd, this.config.command ?? 'codex', args, {
      env: agentEnv(this.config),
      input: req.prompt,
      timeoutMs: req.timeoutMs,
      signal: req.signal,
      keepJobs: true,
      onStdout: onLine,
    });

    let text = lastText;
    try {
      const fromFile = fs.readFileSync(lastFile, 'utf8').trim();
      if (fromFile) text = fromFile;
    } catch {
      /* no last-message file: the stream's last message stands */
    }
    // This turn's own use is what the thread's totals grew by.
    const less = (now: number, was: number | undefined): number => (req.resume && was !== undefined && now >= was ? now - was : now);
    const usage = { inputTokens: less(input, req.before?.inputTokens), outputTokens: less(output, req.before?.outputTokens), costUsd: 0, turns: 1 };
    const totals = input || output ? { inputTokens: input, outputTokens: output } : undefined;
    if (r.error) return { ok: false, text: '', error: `Could not start "${this.config.command ?? 'codex'}": ${r.error}`, usage };
    if (r.aborted) return { ok: false, text, sessionId, error: 'stopped', usage, totals };
    if (r.timedOut) return { ok: false, text, sessionId, error: `timed out after ${Math.round(req.timeoutMs / 1000)} s`, usage, totals };
    if (failure) return { ok: false, text, sessionId, error: failure, usage, totals };
    if (r.code !== 0) return { ok: false, text, sessionId, error: `exit ${r.code}: ${tail(r.stderr, 600).trim()}`, usage, totals };
    if (!text) return { ok: false, text, sessionId, error: 'ended without a message', usage, totals };
    return { ok: true, text, sessionId, usage, totals };
  }
}
