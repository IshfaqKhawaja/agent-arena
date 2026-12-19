import * as path from 'node:path';
import { tail } from '../proc';
import { folderOf, placeIn, runIn } from '../sandbox';
import type { Agent, AgentConfig, TurnRequest, TurnResult } from '../types';
import { agentEnv } from './shared';

/**
 * Any agent with a command line. The prompt goes in by stdin, as an argument (`{prompt}`), or as a
 * file (`{promptFile}`); whatever the command prints is its answer. The command runs with the
 * agent's copy of the project as its working directory and has no memory between turns, so every
 * prompt the engine sends is complete on its own.
 */
export class CustomAgent implements Agent {
  private turn = 0;
  constructor(readonly config: AgentConfig) {}

  async run(req: TurnRequest): Promise<TurnResult> {
    const via = this.config.promptVia ?? 'stdin';
    // The prompt file sits inside the agent's copy: many CLIs may only read under their working
    // directory. `.arena/` is excluded from the copy's diffs.
    const promptFile = placeIn(req.cwd, path.join('.arena', `prompt-${++this.turn}.md`), req.prompt);

    const model = req.model ?? (this.config.model === 'auto' ? '' : this.config.model ?? '');
    const effort = (req.model !== undefined ? req.effort : this.config.effort) ?? '';
    const fill = (a: string): string =>
      a
        .replaceAll('{promptFile}', promptFile)
        .replaceAll('{cwd}', folderOf(req.cwd))
        .replaceAll('{workspace}', req.workspace)
        .replaceAll('{model}', model)
        .replaceAll('{effort}', effort)
        .replaceAll('{prompt}', req.prompt);
    const args = (this.config.args ?? []).map(fill);
    if (via === 'arg' && !(this.config.args ?? []).some((a) => a.includes('{prompt}'))) args.push(req.prompt);

    const r = await runIn(req.cwd, this.config.command ?? '', args, {
      keepJobs: true,
      env: {
        ...agentEnv(this.config),
        ARENA_PROMPT_FILE: promptFile,
        ARENA_READ_ONLY: req.readOnly ? '1' : '0',
        ARENA_WORKSPACE: req.workspace,
      },
      input: via === 'stdin' ? req.prompt : undefined,
      timeoutMs: req.timeoutMs,
      signal: req.signal,
      onStdout: (line) => {
        if (line.trim()) req.onEvent({ t: Date.now(), kind: 'text', text: line });
      },
    });

    const text = r.stdout.trim();
    const usage = { turns: 1 };
    if (r.error) return { ok: false, text: '', error: `Could not start "${this.config.command}": ${r.error}`, usage };
    if (r.aborted) return { ok: false, text, error: 'stopped', usage };
    if (r.timedOut) return { ok: false, text, error: `timed out after ${Math.round(req.timeoutMs / 1000)} s`, usage };
    if (r.code !== 0) return { ok: false, text, error: `exit ${r.code}: ${tail(r.stderr, 600).trim()}`, usage };
    if (!text) return { ok: false, text, error: 'printed nothing', usage };
    return { ok: true, text, usage };
  }
}
