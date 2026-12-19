/**
 * The agents' line to each other while they work: a small MCP server (stdio, newline-delimited
 * JSON-RPC) that Agent Arena adds to every agent's session. It gives an agent two tools:
 *
 *   say     tell or ask a teammate (or everyone) something, now, without waiting for a turn
 *   listen  hear what the others have said to you, waiting a little for an answer if asked to
 *
 * Everything said goes into one log in the run's folder (`log.jsonl`, one message a line), which
 * the engine follows: it shows the messages, and hands each one to an agent whose turn can take a
 * message while it runs. What an agent has heard is kept in `<id>.seen`, so it hears nothing twice.
 *
 * Started as: node talkserver.js <chat folder> <own id> <team as JSON: [{"id": "...", "label": "..."}]>
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface ChatMessage {
  id: string;
  t: number;
  from: string;
  /** A teammate's id, or `all`. */
  to: string;
  text: string;
}

export interface Mate {
  id: string;
  label: string;
}

export function chatLog(dir: string): string {
  return path.join(dir, 'log.jsonl');
}

export function seenFile(dir: string, id: string): string {
  return path.join(dir, `${id.replace(/[^A-Za-z0-9_.-]/g, '_')}.seen`);
}

export function readChat(dir: string): ChatMessage[] {
  let text = '';
  try {
    text = fs.readFileSync(chatLog(dir), 'utf8');
  } catch {
    return [];
  }
  const out: ChatMessage[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line) as ChatMessage;
      if (m && typeof m.text === 'string' && typeof m.from === 'string') out.push(m);
    } catch {
      /* a line still being written */
    }
  }
  return out;
}

export function markSeen(dir: string, id: string, ids: string[]): void {
  if (ids.length) fs.appendFileSync(seenFile(dir, id), ids.join('\n') + '\n');
}

function seenBy(dir: string, id: string): Set<string> {
  try {
    return new Set(fs.readFileSync(seenFile(dir, id), 'utf8').split('\n').filter(Boolean));
  } catch {
    return new Set();
  }
}

/** Messages for `me` that it has not heard yet. */
export function unheard(dir: string, me: string): ChatMessage[] {
  const seen = seenBy(dir, me);
  return readChat(dir).filter((m) => m.from !== me && (m.to === me || m.to === 'all') && !seen.has(m.id));
}

export function post(dir: string, m: Omit<ChatMessage, 'id' | 't'>): ChatMessage {
  const full: ChatMessage = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, t: Date.now(), ...m };
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(chatLog(dir), JSON.stringify(full) + '\n');
  return full;
}

/** Who a name means: an id, or a label or the start of one ("codex", "Claude"). */
export function resolveMate(team: Mate[], name: string): string | undefined {
  const n = name.trim().toLowerCase();
  if (!n) return undefined;
  if (n === 'all' || n === 'everyone') return 'all';
  return (
    team.find((m) => m.id.toLowerCase() === n)?.id ??
    team.find((m) => m.label.toLowerCase() === n)?.id ??
    team.find((m) => m.label.toLowerCase().startsWith(n) || m.id.toLowerCase().startsWith(n))?.id
  );
}

function heard(team: Mate[], list: ChatMessage[]): string {
  const name = (id: string): string => (id === 'user' ? 'The user' : (team.find((m) => m.id === id)?.label ?? id));
  return list.map((m) => `${name(m.from)}${m.to === 'all' ? ' (to everyone)' : ''}: ${m.text}`).join('\n\n');
}

function serve(dir: string, me: string, team: Mate[]): void {
  const others = team.filter((m) => m.id !== me);
  const names = others.map((m) => `${m.label} (id \`${m.id}\`)`).join(', ');
  const tools = [
    {
      name: 'say',
      description: `Say something to your teammates right now, while you all work: ${names}. Tell them what they should know (a finding, a trap you hit, a decision), ask a question, propose who does what, or answer what they said. They hear it at once. It does not wait for an answer; use listen for that.`,
      inputSchema: {
        type: 'object',
        properties: {
          to: { type: 'string', description: `Who it is for: ${others.map((m) => `\`${m.id}\``).join(', ')}, or \`all\`.` },
          message: { type: 'string', description: 'What you say. Short and concrete, as to a colleague at the next desk.' },
        },
        required: ['to', 'message'],
      },
    },
    {
      name: 'listen',
      description: `Hear what your teammates (${names}) have said to you since you last listened. With wait_seconds, wait up to that long for something to be said, for when you asked a question and need the answer to go on.`,
      inputSchema: {
        type: 'object',
        properties: { wait_seconds: { type: 'number', description: 'How long to wait for a message if none is there yet, 0 to 120. Default 0.' } },
      },
    },
  ];
  const write = (msg: unknown): void => {
    process.stdout.write(JSON.stringify(msg) + '\n');
  };
  const take = (): ChatMessage[] => {
    const list = unheard(dir, me);
    markSeen(dir, me, list.map((m) => m.id));
    return list;
  };
  const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
    if (name === 'say') {
      const to = resolveMate(team, String(args.to ?? 'all'));
      const text = String(args.message ?? '').trim();
      if (!to || to === me) return `Nobody called "${String(args.to)}". Say it to ${others.map((m) => `\`${m.id}\``).join(', ')} or \`all\`.`;
      if (!text) return 'Nothing was said: the message is empty.';
      post(dir, { from: me, to, text });
      const back = take();
      return `Said to ${to === 'all' ? 'everyone' : (team.find((m) => m.id === to)?.label ?? to)}.${back.length ? `\n\nMeanwhile they said:\n\n${heard(team, back)}` : ''}`;
    }
    if (name === 'listen') {
      const wait = Math.max(0, Math.min(120, Number(args.wait_seconds) || 0)) * 1000;
      const until = Date.now() + wait;
      let list = take();
      while (!list.length && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 500));
        list = take();
      }
      return list.length ? heard(team, list) : wait ? `Nobody said anything to you in ${Math.round(wait / 1000)} seconds. Go on with your work; listen again later.` : 'Nothing new. Go on with your work; listen again later.';
    }
    throw new Error(`no tool ${name}`);
  };
  let rest = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    rest += chunk;
    for (let at = rest.indexOf('\n'); at >= 0; at = rest.indexOf('\n')) {
      const line = rest.slice(0, at).trim();
      rest = rest.slice(at + 1);
      if (!line) continue;
      let req: { id?: number | string; method?: string; params?: Record<string, unknown> };
      try {
        req = JSON.parse(line);
      } catch {
        continue;
      }
      if (req.id === undefined) continue; // a notification
      const reply = (result: unknown): void => write({ jsonrpc: '2.0', id: req.id, result });
      const fail = (message: string): void => write({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message } });
      if (req.method === 'initialize') {
        reply({ protocolVersion: (req.params?.protocolVersion as string) ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'arena', version: '1.0.0' } });
      } else if (req.method === 'tools/list') {
        reply({ tools });
      } else if (req.method === 'tools/call') {
        const p = req.params ?? {};
        call(String(p.name), (p.arguments as Record<string, unknown>) ?? {}).then(
          (text) => reply({ content: [{ type: 'text', text }] }),
          (e: Error) => reply({ content: [{ type: 'text', text: e.message }], isError: true }),
        );
      } else if (req.method === 'ping') {
        reply({});
      } else {
        fail(`no method ${req.method}`);
      }
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

if (require.main === module) {
  const [dir, me, team] = process.argv.slice(2);
  serve(dir, me, JSON.parse(team || '[]') as Mate[]);
}
