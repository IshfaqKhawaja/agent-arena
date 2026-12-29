/**
 * The agents' line to each other while they work: a small MCP server (stdio, newline-delimited
 * JSON-RPC) that Agent Arena adds to every agent's session. It gives an agent these tools:
 *
 *   say     tell or ask a teammate (or everyone) something, now, without waiting for a turn
 *   listen  hear what the others have said to you, waiting a little for an answer if asked to
 *   look    see what a teammate is doing right now, as a glance at the next screen, and the board
 *   guide   step into a teammate's thinking: name the thought, and say where to take it instead
 *
 * and, for a team that makes one result together, a board of cards that all of them and the user see:
 *
 *   suggest put up a card: an idea worth trying, or a piece of work
 *   weigh   say what speaks for or against someone's card, or how it would be better
 *   pick    take a card: you are on it now
 *   close   say what came of it, or why it is dropped
 *
 * What happens to a card is a message like any other (`card` on it says what), so it reaches the
 * others in the middle of their work, and the board is the sum of those messages.
 *
 * Everything said goes into one log in the run's folder (`log.jsonl`, one message a line), which
 * the engine follows: it shows the messages, and hands each one to an agent whose turn can take a
 * message while it runs. What an agent has heard is kept in `<id>.seen`, so it hears nothing twice.
 *
 * Started as: node talkserver.js <chat folder> <own id> <team as JSON: [{"id": "...", "label": "..."}]> [board]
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
  /** It is about a card of the board: what happened to it. */
  card?: CardMark;
  /** It answers something the other was thinking, not something they said: the thought, in short. */
  on?: string;
}

export interface CardMark {
  /**
   * `put`: a new card. `for`, `against`, `better`: a teammate's view of it. `take`: someone is on
   * it now. `free`: nobody is any more. `done`, `drop`: closed, with what came of it or why not.
   */
  op: 'put' | 'for' | 'against' | 'better' | 'take' | 'free' | 'done' | 'drop';
  /** Which card. Not on `put`: cards are numbered in the order they went up. */
  n?: number;
  /** On `put`: the card in a few words. */
  title?: string;
}

/** A card of the board as it stands. */
export interface Card {
  n: number;
  t: number;
  /** Who put it up: an agent, the judge or `user`. */
  by: string;
  title: string;
  /** Why it is worth doing, or what exactly is meant. */
  why: string;
  status: 'open' | 'taken' | 'done' | 'dropped';
  /** Who is on it, or was when it closed. */
  who?: string;
  takenAt?: number;
  /** What came of it. */
  result?: string;
  closedBy?: string;
  closedAt?: number;
  /** What the others said about it, in order. */
  views: { t: number; by: string; stance: 'for' | 'against' | 'better'; text: string }[];
}

/** The board: what the messages about cards add up to. Of two who pick the same card, the first has it. */
export function cardsOf(log: ChatMessage[]): Card[] {
  const cards: Card[] = [];
  for (const m of log) {
    const mark = m.card;
    if (!mark) continue;
    if (mark.op === 'put') {
      cards.push({ n: cards.length + 1, t: m.t, by: m.from, title: mark.title ?? m.text, why: mark.title ? m.text : '', status: 'open', views: [] });
      continue;
    }
    const c = cards[(mark.n ?? 0) - 1];
    if (!c) continue;
    if (mark.op === 'for' || mark.op === 'against' || mark.op === 'better') c.views.push({ t: m.t, by: m.from, stance: mark.op, text: m.text });
    else if (mark.op === 'take') {
      if (c.status !== 'open') continue;
      c.status = 'taken';
      c.who = m.from;
      c.takenAt = m.t;
    } else if (mark.op === 'free') {
      if (c.status !== 'taken') continue;
      c.status = 'open';
      c.who = undefined;
      c.takenAt = undefined;
    } else if (c.status === 'open' || c.status === 'taken') {
      c.status = mark.op === 'done' ? 'done' : 'dropped';
      c.result = m.text;
      c.closedBy = m.from;
      c.closedAt = m.t;
      c.who ??= m.from;
    }
  }
  return cards;
}

/** A message as it is told to an agent: one about a card says which card, and what happened to it. */
export function spoken(m: ChatMessage, log: ChatMessage[]): string {
  if (m.on) return `(on what you were thinking, "${m.on}") ${m.text}`;
  if (!m.card) return m.text;
  if (m.card.op === 'put') {
    const n = log.filter((x) => x.card?.op === 'put').findIndex((x) => x.id === m.id) + 1;
    return `(puts up card ${n || '?'}) ${m.card.title ?? ''}${m.text ? `: ${m.text}` : ''}`;
  }
  const c = cardsOf(log)[(m.card.n ?? 0) - 1];
  const what = { for: 'is for', against: 'is against', better: 'would do differently', take: 'picks', free: 'puts back', done: 'closes', drop: 'drops' }[m.card.op];
  return `(${what} card ${m.card.n}${c ? `, "${c.title}"` : ''}) ${m.text}`.trim();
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

const nudgeFile = (dir: string, id: string): string => path.join(dir, `nudge-${id.replace(/[^\w.-]/g, '_')}`);
/** A message is read between two steps, so one handed over while the call to `listen` was being written comes after it. */
const JUST_BEFORE_MS = 5000;

/**
 * Something was put in front of an agent directly, in the turn it is in. It reads that when its
 * present step ends; if that step is `listen`, waiting for just this, the wait is over.
 */
export function nudge(dir: string, id: string): void {
  try {
    fs.writeFileSync(nudgeFile(dir, id), String(Date.now()));
  } catch {
    /* no line in this run */
  }
}

function nudged(dir: string, id: string, since: number): boolean {
  try {
    const at = Number(fs.readFileSync(nudgeFile(dir, id), 'utf8'));
    if (!(at >= since)) return false;
    fs.rmSync(nudgeFile(dir, id), { force: true });
    return true;
  } catch {
    return false;
  }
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
  // Who is on which card is seen on the board: nobody is spoken to about it.
  return readChat(dir).filter((m) => m.from !== me && (m.to === me || m.to === 'all') && m.card?.op !== 'take' && m.card?.op !== 'free' && !seen.has(m.id));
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

const nameIn = (team: Mate[]) => (id: string): string => (id === 'user' ? 'The user' : (team.find((m) => m.id === id)?.label ?? (id === 'judge' ? 'The judge' : id === 'tests' ? 'The tests' : id)));

function heard(team: Mate[], list: ChatMessage[], log: ChatMessage[]): string {
  const name = nameIn(team);
  return list.map((m) => `${name(m.from)}${m.to === 'all' ? ' (to everyone)' : ''}: ${spoken(m, log)}`).join('\n\n');
}

/** The board in words, for an agent: a line per card, with what is said against it. */
export function boardText(team: Mate[], cards: Card[], me?: string): string {
  if (!cards.length) return 'The board is empty.';
  const name = (id: string): string => (id === me ? 'you' : nameIn(team)(id));
  const flat = (text: string, n: number): string => {
    const one = text.replace(/\s+/g, ' ').trim();
    return one.length > n ? `${one.slice(0, n)}…` : one;
  };
  return `The board:\n${cards.map((c) => {
    const how = c.status === 'open' ? `open, from ${name(c.by)}` : c.status === 'taken' ? `${name(c.who!)} ${c.who === me ? 'are' : 'is'} on it` : c.status === 'done' ? `done by ${name(c.who!)}` : 'dropped';
    const out = c.result ? ` -> ${flat(c.result, 240)}` : '';
    const views = c.status === 'open' || c.status === 'taken' ? c.views.map((v) => `\n     ${name(v.by)} ${v.by === me ? 'are' : 'is'} ${v.stance === 'better' ? 'for doing it differently' : v.stance}: ${flat(v.text, 200)}`).join('') : '';
    return `  ${c.n}. [${how}] ${flat(c.title, 140)}${c.why && c.status === 'open' ? `: ${flat(c.why, 200)}` : ''}${out}${views}`;
  }).join('\n')}`;
}

/** The last things a teammate did, from the record of its work that the run keeps beside the chat. */
export function glance(dir: string, id: string, max = 14): string[] {
  let text = '';
  try {
    const file = path.join(dir, '..', 'transcripts', `${id}.jsonl`);
    const size = fs.statSync(file).size;
    const from = Math.max(0, size - 200_000);
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - from);
      fs.readSync(fd, buf, 0, buf.length, from);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const out: string[] = [];
  const ago = (t: number): string => {
    const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
    return sec < 90 ? `${sec} s ago` : `${Math.round(sec / 60)} min ago`;
  };
  const word: Record<string, string> = { tool: 'ran', text: 'wrote', thinking: 'thought', result: 'got' };
  for (const line of text.split('\n')) {
    try {
      const m = JSON.parse(line) as { t?: number; kind?: string; text?: string };
      if (!m.kind || !word[m.kind] || typeof m.text !== 'string' || !m.text.trim()) continue;
      const flat = m.text.replace(/\s+/g, ' ').trim();
      out.push(`${ago(m.t ?? Date.now())}, ${word[m.kind]}: ${flat.length > 350 ? `${flat.slice(0, 350)}…` : flat}`);
    } catch {
      /* the first line may be cut, the last may still be written */
    }
  }
  return out.slice(-max);
}

function serve(dir: string, me: string, team: Mate[], board: boolean): void {
  const others = team.filter((m) => m.id !== me);
  const names = others.map((m) => `${m.label} (id \`${m.id}\`)`).join(', ');
  const tools = [
    {
      name: 'say',
      description: `Say something to your teammates right now, while you all work: ${names}. Propose who does what, tell them what you just found or finished, ask, disagree, answer. They hear it at once, in the middle of what they are doing. It does not wait for an answer; use listen for that.`,
      inputSchema: {
        type: 'object',
        properties: {
          to: { type: 'string', description: `Who it is for: ${others.map((m) => `\`${m.id}\``).join(', ')}, or \`all\`.` },
          message: { type: 'string', description: 'What you say, the way you would say it to a colleague at the next desk: one to three plain sentences, in the first person. No headings or lists.' },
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
    {
      name: 'look',
      description: `See what a teammate (${names}) is doing right now: the last commands it ran, what came out, and what it was thinking.${board ? ' It shows the board too.' : ''} Use it before you ask what they are on, before you touch something of theirs, or to see whether they need a hand. They are not disturbed by it.`,
      inputSchema: {
        type: 'object',
        properties: { at: { type: 'string', description: `Whom to look at: ${others.map((m) => `\`${m.id}\``).join(', ')}.${others.length === 1 ? ' May be left out.' : ''}` } },
      },
    },
    ...(board ? [
      {
        name: 'guide',
        description: `Step into a teammate's thinking (${names}). What goes through their mind reaches you while you work, and \`look\` shows it: when you see a thought going wrong, know what they are circling around, or can save them a detour, say so at once. They get it in the middle of that thought.`,
        inputSchema: {
          type: 'object',
          properties: {
            to: { type: 'string', description: `Whose thought it is: ${others.map((m) => `\`${m.id}\``).join(', ')}.` },
            thought: { type: 'string', description: 'The thought you mean, in their words, shortened to one sentence.' },
            advice: { type: 'string', description: 'Where to take it instead, or what they are missing, and why: one to three plain sentences, with the number, file or reason that shows it.' },
          },
          required: ['to', 'thought', 'advice'],
        },
      },
      {
        name: 'suggest',
        description: 'Put a card on the board your team and the user see: one idea worth trying, or one piece of work. Whoever suits it best picks it up, which need not be you. Put up what you think of when you think of it, also ideas that compete with one that is up already. The others are told.',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'The card in a few words, so that everyone knows what is meant: "Cache the parsed config", "Try a radial basis layer".' },
            why: { type: 'string', description: 'One or two sentences: why it is worth doing, or how you would tell whether it worked.' },
          },
          required: ['title'],
        },
      },
      {
        name: 'weigh',
        description: 'Say what you think of a teammate\'s card, before work goes into it or while it does: what speaks for it, what speaks against it, or how it would be better. Give the reason, from what you know or have checked. An honest doubt early is worth more than a polite yes.',
        inputSchema: {
          type: 'object',
          properties: {
            card: { type: 'number', description: 'The number of the card.' },
            view: { type: 'string', enum: ['for', 'against', 'better'], description: '`for`: do it. `against`: do not, or not now. `better`: yes, but differently.' },
            why: { type: 'string', description: 'Your reason, in one or two sentences.' },
          },
          required: ['card', 'view', 'why'],
        },
      },
      {
        name: 'pick',
        description: 'Take a card: you are on it from now, and everyone sees that. Do it before you start, so that nobody does the same thing twice.',
        inputSchema: { type: 'object', properties: { card: { type: 'number', description: 'The number of the card.' } }, required: ['card'] },
      },
      {
        name: 'close',
        description: 'Close a card with what came of it. The others are told, so you need not say it again.',
        inputSchema: {
          type: 'object',
          properties: {
            card: { type: 'number', description: 'The number of the card.' },
            result: { type: 'string', description: 'What came of it, in a sentence or two: what works now and where, or the number you measured. For a dropped card, why.' },
            dropped: { type: 'boolean', description: 'true when it is not done and not going to be.' },
          },
          required: ['card', 'result'],
        },
      },
    ] : []),
  ];
  const write = (msg: unknown): void => {
    process.stdout.write(JSON.stringify(msg) + '\n');
  };
  const take = (): ChatMessage[] => {
    const list = unheard(dir, me);
    markSeen(dir, me, list.map((m) => m.id));
    return list;
  };
  const told = (back: ChatMessage[], lead: string): string => (back.length ? `\n\n${lead}\n\n${heard(team, back, readChat(dir))}` : '');
  const shown = (): string => `\n\n${boardText(team, cardsOf(readChat(dir)), me)}`;
  const card = (name: string, args: Record<string, unknown>): string => {
    const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
    if (name === 'suggest') {
      const title = text(args.title);
      if (!title) return 'A card needs a title: the idea or the piece of work in a few words.';
      const twin = cardsOf(readChat(dir)).find((c) => c.title.toLowerCase() === title.toLowerCase() && c.status !== 'dropped');
      if (twin) return `That card is up already: number ${twin.n}.${shown()}`;
      const mine = post(dir, { from: me, to: 'all', text: text(args.why), card: { op: 'put', title } });
      const n = readChat(dir).filter((m) => m.card?.op === 'put').findIndex((m) => m.id === mine.id) + 1;
      return `Card ${n} is up.${shown()}${told(take(), 'Meanwhile they said:')}`;
    }
    const n = Math.round(Number(args.card));
    const c = cardsOf(readChat(dir))[n - 1];
    if (!c) return `There is no card ${String(args.card)}.${shown()}`;
    if (name === 'weigh') {
      const op = args.view === 'for' || args.view === 'against' || args.view === 'better' ? args.view : undefined;
      const why = text(args.why);
      if (!op || !why) return 'Say which way you see it (`for`, `against` or `better`), and why.';
      if (c.status === 'done' || c.status === 'dropped') return `Card ${n} is closed. If it should be taken up again, put up a new one.`;
      // A yes concerns whoever suggested it; a doubt, everyone.
      post(dir, { from: me, to: op === 'for' && team.some((m) => m.id === c.by) && c.by !== me ? c.by : 'all', text: why, card: { op, n } });
      return `Said.${told(take(), 'Meanwhile they said:')}`;
    }
    if (name === 'pick') {
      if (c.status === 'done' || c.status === 'dropped') return `Card ${n} is closed already.${shown()}`;
      post(dir, { from: me, to: 'all', text: '', card: { op: 'take', n } });
      const now = cardsOf(readChat(dir))[n - 1];
      if (now.who !== me) return `${nameIn(team)(now.who!)} is on card ${n} already. Pick another, or offer a hand with \`say\`.${shown()}`;
      const doubts = c.views.filter((v) => v.by !== me && v.stance !== 'for');
      return `You are on card ${n}: ${c.title}.${doubts.length ? `\n\nNot everyone agrees with it as it stands. Settle that first, or show with a quick try who is right:\n${doubts.map((v) => `- ${nameIn(team)(v.by)}: ${v.text}`).join('\n')}` : ''}${told(take(), 'Meanwhile they said:')}`;
    }
    const result = text(args.result);
    if (!result) return 'Say what came of it, in a sentence.';
    if (c.status === 'done' || c.status === 'dropped') return `Card ${n} is closed already: ${c.result ?? ''}`;
    if (c.status === 'open' && args.dropped !== true) post(dir, { from: me, to: 'all', text: '', card: { op: 'take', n } });
    post(dir, { from: me, to: 'all', text: result, card: { op: args.dropped === true ? 'drop' : 'done', n } });
    return `Card ${n} is closed.${shown()}${told(take(), 'Meanwhile they said:')}`;
  };
  const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
    if (board && ['suggest', 'weigh', 'pick', 'close'].includes(name)) return card(name, args);
    if (name === 'say') {
      const to = resolveMate(team, String(args.to ?? 'all'));
      const text = String(args.message ?? '').trim();
      if (!to || to === me) return `Nobody called "${String(args.to)}". Say it to ${others.map((m) => `\`${m.id}\``).join(', ')} or \`all\`.`;
      if (!text) return 'Nothing was said: the message is empty.';
      post(dir, { from: me, to, text });
      return `Said to ${to === 'all' ? 'everyone' : (team.find((m) => m.id === to)?.label ?? to)}.${told(take(), 'Meanwhile they said:')}`;
    }
    if (name === 'guide' && board) {
      const to = resolveMate(team, String(args.to ?? (others.length === 1 ? others[0].id : '')));
      const thought = String(args.thought ?? '').replace(/\s+/g, ' ').trim();
      const text = String(args.advice ?? '').trim();
      if (!to || to === me || to === 'all') return `Say whose thought you mean: ${others.map((m) => `\`${m.id}\``).join(', ')}.`;
      if (!thought || !text) return 'Name the thought, and say where to take it instead and why.';
      post(dir, { from: me, to, text, on: thought.length > 240 ? `${thought.slice(0, 240)}…` : thought });
      return `${nameIn(team)(to)} has it in front of them.${told(take(), 'Meanwhile they said:')}`;
    }
    if (name === 'listen') {
      const wait = Math.max(0, Math.min(120, Number(args.wait_seconds) || 0)) * 1000;
      const until = Date.now() + wait;
      const since = Date.now() - JUST_BEFORE_MS;
      let list = take();
      while (!list.length && Date.now() < until) {
        if (nudged(dir, me, since)) return 'Something was just said to you: it follows this.';
        await new Promise((r) => setTimeout(r, 200));
        list = take();
      }
      return list.length ? heard(team, list, readChat(dir)) : wait ? `Nobody said anything to you in ${Math.round(wait / 1000)} seconds. Go on with your work; listen again later.` : 'Nothing new. Go on with your work; listen again later.';
    }
    if (name === 'look') {
      const at = args.at === undefined && others.length === 1 ? others[0].id : resolveMate(team, String(args.at ?? ''));
      if (!at || at === 'all' || at === me) return `Say whom to look at: ${others.map((m) => `\`${m.id}\``).join(', ')}.`;
      const label = team.find((m) => m.id === at)?.label ?? at;
      const seen = glance(dir, at);
      return `${seen.length ? `${label}, oldest first:\n\n${seen.join('\n')}` : `${label} has not done anything yet.`}${board ? shown() : ''}${told(take(), 'And they said to you:')}`;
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
  const [dir, me, team, board] = process.argv.slice(2);
  serve(dir, me, JSON.parse(team || '[]') as Mate[], board === 'board');
}
