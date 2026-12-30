import { tail } from '../proc';
import { limitReached } from '../routing';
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
const TALK_TOOLS = ',mcp__arena__say,mcp__arena__listen,mcp__arena__look,mcp__arena__guide,mcp__arena__suggest,mcp__arena__weigh,mcp__arena__pick,mcp__arena__close';
/** For a turn in the user's real project: it reads, there and on the web, and has nothing it could change something with. */
const EYES = 'Read,Glob,Grep,WebFetch,WebSearch';
const HANDS = ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
/** The tools Claude Code starts helpers of its own with. `Agent` is listed under `Task` by some versions. */
const SUBAGENT_TOOLS = ['Agent', 'Task', 'Workflow'];

/** Set once the exported API key was refused, so every later Claude turn in this process goes straight to the login. */
let keyRefused = false;
/** Anything here means the turn is paid for some other way than a claude.ai login, whatever the CLI says about keys. */
const PAID_ELSEWHERE = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
/** What a Claude Code on this machine turned down, by its command: another copy of it may well do it. */
const turnedDown = {
  /** `--permission-mode auto`. */
  auto: new Set<string>(),
  /** `--permission-mode bypassPermissions` (a policy, or running as root). */
  bypass: new Set<string>(),
  /** To start with the switch to no checks prepared: then only the next step can have it. */
  switch: new Set<string>(),
  /** To move a command to the background at `DEAF_MS`: it ends the command instead. */
  move: new Set<string>(),
};
/**
 * The longest a command may keep Claude from hearing anything. What is said to it is read between two
 * steps, so a ten-minute command in the way means ten minutes of a colleague who does not answer. After
 * this long Claude Code moves the command to the background, and wakes Claude when it is through.
 */
const DEAF_MS = 45_000;
/** How long a turn that ended while such a command was still running is kept open for what comes of it. */
const PAUSE_MS = 15 * 60_000;

/** Why Claude Code would not run a tool, from what it told the model. undefined: an ordinary failure. */
export function refusal(text: string): string | undefined {
  if (/denied by a built-in Claude Code safety check/i.test(text)) return 'Claude Code has a check of its own on deletions that could take away more than intended.';
  if (/denied by the Claude Code auto mode classifier/i.test(text)) {
    const reason = /Reason:\s*\[?([^\].\n]+)/i.exec(text)?.[1].trim();
    return `Claude's safety check stopped it${reason ? `: ${reason.toLowerCase()}` : ''}.`;
  }
  if (/permission (?:for this \w+ (?:was|has been) denied|to use \S+ (?:was|has been) denied)|requested permissions? to .{0,80} haven't granted|this command requires approval/i.test(text)) return 'Claude Code needs a permission for it.';
  return undefined;
}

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
    if (req.talk && !turnedDown.move.has(this.command) && !this.config.env?.BASH_MAX_TIMEOUT_MS) {
      env.BASH_DEFAULT_TIMEOUT_MS = String(DEAF_MS);
      env.BASH_MAX_TIMEOUT_MS = String(DEAF_MS);
    }
    if (keyRefused) delete env.ANTHROPIC_API_KEY;
    // About the machine, not about this agent: it belongs in the run's notes, not in whichever lane met it first.
    const notice = req.onNotice ?? ((text: string): void => req.onEvent({ t: Date.now(), kind: 'info', text }));
    const first = await this.once(req, env);
    // An exported API key overrides the claude.ai login. When that key cannot pay, use the login.
    const keyProblem = /credit balance is too low|invalid api key|invalid x-api-key/i.test(`${first.error ?? ''} ${first.text}`);
    // Auto mode is the "everything, approved by a safety check" mode. Where the account or CLI lacks it,
    // fall back to edits and shell in the copy.
    // No checks asked for, and refused here: the safety check of auto mode it is.
    if (!first.ok && this.unchecked && /permission.?mode|bypass|dangerously|not (available|enabled|supported)/i.test(first.error ?? '') && !first.text) {
      turnedDown.bypass.add(this.command);
      notice('Running Claude with no checks is not allowed here; it continues in auto mode, where its safety check approves each command.');
      return this.once(req, env);
    }
    if (!first.ok && this.full && !turnedDown.switch.has(this.command) && !first.text && /allow-dangerously|unknown option|dangerously-skip/i.test(first.error ?? '')) {
      turnedDown.switch.add(this.command);
      return this.once(req, env);
    }
    if (!first.ok && this.full && !turnedDown.auto.has(this.command) && /permission.?mode|auto mode|not (available|enabled|supported)/i.test(first.error ?? '') && !first.text) {
      turnedDown.auto.add(this.command);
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

  private get command(): string {
    return this.config.command ?? 'claude';
  }

  /** Full access: every tool the user's Claude Code has (MCP servers, skills, subagents, web). */
  private get full(): boolean {
    return this.config.access !== 'restricted';
  }

  /** Everything, with no safety check on what it runs: as Codex runs on full access. */
  private get unchecked(): boolean {
    return this.config.access === 'unchecked' && !turnedDown.bypass.has(this.command);
  }

  private async once(req: TurnRequest, env: NodeJS.ProcessEnv): Promise<TurnResult> {
    // Its input is a stream too: that is how a message reaches it while a turn is running.
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];
    const model = req.model ?? this.config.model;
    const effort = req.model !== undefined ? req.effort : this.config.effort;
    if (model && model !== 'auto') args.push('--model', model);
    if (effort) args.push('--effort', effort);
    if (req.resume) args.push('--resume', req.resume);
    // One agent per seat unless the run allows more: a helper runs on the seat's model beside it,
    // and a few of them at once can use up a plan's limit before the seat has written its reply.
    // A read-only turn keeps the tools the session has. Taking tools away changes the start of what the
    // model is sent, which throws away the session's prompt cache: the turn after it pays again for the
    // whole conversation, at the price of writing it, and so does the next turn that gives them back.
    // Read-only is said in the prompt and the engine restores the copy after the turn (Bash could
    // always write); with restricted access the tools are only not allowed, which keeps the cache.
    const deny = this.config.subagents === true && !req.eyesOnly ? [] : [...SUBAGENT_TOOLS];
    if (req.eyesOnly) {
      deny.push(...HANDS);
      // The user's other servers are left out too: any of them could write somewhere, and it starts faster.
      args.push('--permission-mode', 'default', '--allowedTools', EYES, '--strict-mcp-config');
    } else if (this.unchecked) args.push('--permission-mode', 'bypassPermissions');
    else if (this.full && !turnedDown.auto.has(this.command)) {
      args.push('--permission-mode', 'auto', ...(req.talk ? ['--allowedTools', TALK_TOOLS.slice(1)] : []));
      // Changes nothing by itself: it only lets the user take the checks off while this turn is running.
      if (!turnedDown.switch.has(this.command)) args.push('--allow-dangerously-skip-permissions');
    }
    else if (req.readOnly) args.push('--allowedTools', READ_TOOLS + (req.talk ? TALK_TOOLS : ''));
    else args.push('--permission-mode', 'acceptEdits', '--allowedTools', WRITE_TOOLS + (req.talk ? TALK_TOOLS : ''));
    if (deny.length) args.push('--disallowedTools', deny.join(','));
    // The line to the other agents. Added on every turn of the run, so the tools the session has do
    // not change from one turn to the next (that would throw away its prompt cache).
    if (req.talk && !req.eyesOnly) {
      args.push('--mcp-config', JSON.stringify({ mcpServers: { arena: { type: 'stdio', command: req.talk.command, args: req.talk.args, env: req.talk.env } } }));
    }
    // Without this the stream carries thinking blocks with no text in them.
    if (!(this.config.args ?? []).includes('--settings')) args.push('--settings', '{"showThinkingSummaries":true}');
    args.push(...(this.config.args ?? []));

    let sessionId: string | undefined;
    let lastText = '';
    // Claude says at the start of a turn where its key comes from; "none" is the claude.ai login.
    let keySource: string | undefined;
    let final: { text: string; isError: boolean; cost: number; input: number; output: number; turns: number } | undefined;
    const said = (text: string): string => JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n';
    let io: { write: (text: string) => boolean; end: () => void } | undefined;
    /** The turn's reply is not in yet: a message can still be handed to it. */
    let open = true;
    /** Commands moved to the background because they took long, and not through yet. */
    const moved = new Set<string>();
    /** The last reply only ended a turn that such a command is going to wake again. */
    let paused = false;
    let pause: NodeJS.Timeout | undefined;
    /** The reply is in: nothing more is handed over, and the process may end. */
    const finish = (): void => {
      clearTimeout(pause);
      open = false;
      io?.end();
    };
    /** What each tool call was for, to name the one that was refused. */
    const calls = new Map<string, string>();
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
      if (ev.type === 'system' && ev.subtype === 'init' && typeof ev.apiKeySource === 'string') keySource = ev.apiKeySource;
      if (ev.type === 'system' && typeof ev.task_id === 'string') {
        const patch = (ev.patch ?? {}) as { is_backgrounded?: boolean; status?: string };
        if (ev.subtype === 'task_updated' && patch.is_backgrounded) moved.add(ev.task_id);
        else if (ev.subtype === 'task_notification' || (ev.subtype === 'task_updated' && patch.status && patch.status !== 'running')) moved.delete(ev.task_id);
      }
      // It would not take the checks off in this step after all: only a step started without them can.
      if (ev.type === 'control_response') {
        const answer = (ev.response ?? {}) as { subtype?: string; request_id?: string };
        if (answer.subtype === 'error' && answer.request_id?.startsWith('mode-bypassPermissions')) turnedDown.switch.add(this.command);
      }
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
            const input = (b.input ?? {}) as Record<string, unknown>;
            if (typeof b.id === 'string') calls.set(b.id, typeof input.command === 'string' ? input.command : describeTool(String(b.name), input));
            emit('tool', describeTool(String(b.name), input));
          }
        }
      } else if (ev.type === 'user') {
        for (const b of blocks) {
          if (b.type !== 'tool_result' || !b.is_error) continue;
          const said = resultText(b.content);
          if (/command timed out after (?:45s|45000|0?m? ?45)/i.test(said)) turnedDown.move.add(this.command);
          emit('result', 'failed: ' + brief(said, 400));
          const why = refusal(said);
          const what = calls.get(String(b.tool_use_id));
          if (why && what && this.config.access !== 'restricted') req.onRefused?.(what, why);
        }
      } else if (ev.type === 'result') {
        const usage = (ev.usage ?? {}) as Record<string, number>;
        const tokensIn = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
        const cost = typeof ev.total_cost_usd === 'number' ? ev.total_cost_usd : 0;
        if (!final) {
          final = {
            text: typeof ev.result === 'string' ? ev.result : '',
            isError: ev.is_error === true || (typeof ev.subtype === 'string' && ev.subtype !== 'success'),
            cost,
            input: tokensIn,
            output: usage.output_tokens ?? 0,
            turns: 1,
          };
        } else {
          if (paused) {
            // It went on once its command was through: that is the reply, unless it only adds a line to it.
            const now = typeof ev.result === 'string' ? ev.result.trim() : '';
            final.text = final.text.length > 400 && now.length < final.text.length / 2 ? `${final.text}\n\n${now}`.trim() : now || final.text;
            final.isError = ev.is_error === true;
          }
          // Otherwise a message handed over as the reply was being written got a short turn of its own:
          // the reply to the task stands. What that turn used is counted either way.
          final.cost = Math.max(final.cost, cost);
          final.input += tokensIn;
          final.output += usage.output_tokens ?? 0;
        }
        paused = moved.size > 0 && !final.isError && open;
        if (paused) pause ??= setTimeout(finish, PAUSE_MS);
        else finish();
      }
    };

    const r = await runIn(req.cwd, this.config.command ?? 'claude', args, {
      env,
      input: said(req.prompt),
      stdin: (x) => {
        io = x;
        if (!open) x.end();
        else {
          req.live?.((text) => open && x.write(said(text)), {
            access: (to) => {
              if (!open || !this.full || req.eyesOnly || (to === 'unchecked' && (turnedDown.switch.has(this.command) || turnedDown.bypass.has(this.command)))) return false;
              const mode = to === 'unchecked' ? 'bypassPermissions' : to === 'full' ? 'auto' : undefined;
              return !!mode && x.write(JSON.stringify({ type: 'control_request', request_id: `mode-${mode}-${Date.now()}`, request: { subtype: 'set_permission_mode', mode } }) + '\n');
            },
          });
        }
      },
      timeoutMs: req.timeoutMs,
      signal: req.signal,
      keepJobs: true,
      onStdout: onLine,
    });
    clearTimeout(pause);

    // On the login the figure is an estimate at API prices, not a charge. Said only when Claude itself says "no key".
    const onPlan = keySource === 'none' && !PAID_ELSEWHERE.some((k) => env[k]);
    // Claude Code gives the cost of the whole session, earlier turns of a resumed one included (its
    // token counts are the turn's own). This turn's cost is what the session cost grew by.
    const before = req.resume ? req.before?.costUsd : undefined;
    const cost = final ? (before !== undefined && final.cost >= before ? final.cost - before : final.cost) : 0;
    const usage = final
      ? { inputTokens: final.input, outputTokens: final.output, costUsd: cost, planUsd: onPlan ? cost : 0, turns: 1 }
      : { turns: 1 };
    const totals = final ? { costUsd: final.cost } : undefined;
    if (r.error) return { ok: false, text: '', error: `Could not start "${this.config.command ?? 'claude'}": ${r.error}`, usage };
    if (r.aborted) return { ok: false, text: lastText, sessionId, error: 'stopped', usage, totals };
    if (r.timedOut) return { ok: false, text: lastText, sessionId, error: `timed out after ${Math.round(req.timeoutMs / 1000)} s`, usage, totals };
    if (!final) {
      return { ok: false, text: lastText, sessionId, error: `ended without a result (exit ${r.code}): ${tail(r.stderr, 600).trim()}`, usage };
    }
    if (final.isError) return { ok: false, text: final.text || lastText, sessionId, error: final.text || `error (exit ${r.code})`, usage, totals };
    // A turn cut off by the plan's limit ends "successfully", with the limit notice in place of a reply.
    const reply = (final.text || lastText).trim();
    if (reply.length < 300 && limitReached(reply)) return { ok: false, text: '', sessionId, error: reply, usage, totals };
    return { ok: true, text: final.text || lastText, sessionId, usage, totals };
  }
}
