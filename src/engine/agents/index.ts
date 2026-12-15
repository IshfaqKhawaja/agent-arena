import type { Agent, AgentConfig } from '../types';
import { ClaudeAgent } from './claude';
import { CodexAgent } from './codex';
import { CustomAgent } from './custom';

export function createAgent(config: AgentConfig): Agent {
  switch (config.type) {
    case 'claude':
      return new ClaudeAgent(config);
    case 'codex':
      return new CodexAgent(config);
    case 'custom':
      return new CustomAgent(config);
  }
}
