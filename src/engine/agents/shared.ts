import type { AgentConfig } from '../types';

/** One line, at most `n` characters. */
export function brief(text: string, n: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

/** The parent environment, minus `drop`, plus the agent's own `env` (null removes a variable). */
export function agentEnv(config: AgentConfig, drop: string[] = []): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of drop) delete env[k];
  for (const [k, v] of Object.entries(config.env ?? {})) {
    if (v === null) delete env[k];
    else env[k] = v;
  }
  return env;
}
