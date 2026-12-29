#!/usr/bin/env node
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline/promises';
import {
  Arena, CONFIG_FILE, JOBS, SAMPLE_CONFIG, TIERS, agentFor, applyToWorkspace, autoRoster, describeChoice, detect, loadConfig, newRunId, readState,
  defaultLimitsFile, pruneCopies, removeSandboxes, scoreboardText, type ArenaEvent, type Detection, type Job, type RosterEntry, type RunState, type Tier, allRunRoots, projectRuns,
} from './engine';

const HELP = `Agent Arena: several agents, one prompt, one result.

  arena run "<prompt>" [options]     run the agents on a prompt
  arena detect                       list the agent tools found on this machine, with their models
  arena init [--workspace <dir>]     write a sample ${CONFIG_FILE}
  arena clean [--runs <dir>]         delete the project copies of all recorded runs (records are kept)

Options for run:
  --workspace <dir>     project folder (default: current directory)
  --config <file>       config file (default: <workspace>/${CONFIG_FILE})
  --agents <list>       who takes part: tool[:model[:effort]], comma separated; the same tool may
                        appear several times (claude:opus,claude:sonnet,codex:gpt-5.6-luna:high).
                        The model "auto" lets the seat change model with the step (claude:auto).
                        Default: the agents in the config, else one per tool found, each on the
                        model and effort set in the tool itself
  --style together|compete   together (default): they work on one result at the same time, in one
                        folder, talking as they go, and the judge checks it. compete: each builds
                        its own; they review each other and the best one wins or is combined
  --no-minds            working together, they do not follow each other's thinking (by default what
                        goes through one's mind reaches the others about once a minute)
  --access full|unchecked|restricted   what the agents may run: everything, with Claude's own safety
                        check on each command (default); everything, with no check; or only files
                        and shell in their own copy
  --judge <spec>        tool[:model[:effort]] of the judge (default: the first agent's tool)
  --ask never|start|always   when the judge may put questions to you (default: always, in a terminal)
  --mode solve|discuss  solve: change code and score it. discuss: answer a question
  --test "<command>"    test command, overriding the config
  --rounds <n>          how often the work is taken up again after a check (together: the judge or the
                        tests send it back; compete: merge and vote)

When they compete:
  --discuss <n>         after the reviews the agents talk to each other, one at a time: at most n
                        messages each, or "unlimited" (the default); 0 turns it off
  --watch, --no-watch   while the agents work, each on its own, they look at each other: one is
                        shown what another is thinking and doing, and tells it when it is going
                        off course (on by default with two agents; "watch": "off" in the config
                        turns it off)
  --watch-every <sec>   with --watch: seconds between two rounds of looks (default: 180)
  --grace <n>           once one result passes every test, the others get n times as long as it
                        took (at least a minute); whoever is still on its first result is then
                        stopped and the run goes on without it (default 0: wait for everyone)
  --no-peer-vote        the agents do not rank every result at the end (by default each one
                        does, its own included; without a judge their ranking picks the winner)
  --lead <who>          who writes the common solution: auto (the judge decides whether and who),
                        best, judge, or an agent id
  --no-talk             the agents do not talk to each other while they work (by default they
                        can, with say and listen tools)

In every run:
  --no-subagents        each seat is one agent: no subagents of its own (by default an agent may
                        start them, as when you run it yourself; several at once use up a plan's
                        limit fast)
  --talk                the agents discuss the prompt among themselves and the judge sums it up;
                        nothing is built (needs two agents)
  --route <list>        for seats on auto, the strength per step: step=strong|balanced|cheap, comma
                        separated (steps: ${JOBS.join(', ')})
  --attach <paths>      files and folders for the agents to read, comma separated (images too)
  --no-writeup          do not write a commit message and PR text at the end
  --no-branch           make no branch: by default a run in a git project gets a branch of its own at the
                        start, with your uncommitted work on it, and the result goes on it
  --no-judge            nobody asks questions; the scoreboard and votes decide
  --runs <dir>          where run records go (default: ~/.agent-arena/projects/<project path>/runs,
                        the same folder the VS Code panel lists)
  --apply               apply the winning patch to the workspace when the run ends
  --quiet               print phases and the result only
`;

function parse(argv: string[]): { cmd: string; rest: string[]; flags: Map<string, string | true> } {
  const flags = new Map<string, string | true>();
  const rest: string[] = [];
  const valued = new Set(['workspace', 'config', 'agents', 'judge', 'ask', 'mode', 'test', 'rounds', 'discuss', 'runs', 'route', 'lead', 'attach', 'watch-every', 'grace', 'style', 'access']);
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const name = a.slice(2);
      if (valued.has(name)) {
        const v = argv[++i];
        if (v === undefined) throw new Error(`--${name} needs a value`);
        flags.set(name, v);
      } else flags.set(name, true);
    } else rest.push(a);
  }
  return { cmd: argv[0] ?? 'help', rest, flags };
}

function entry(spec: string, d: Detection): RosterEntry {
  const [provider, model = '', effort = ''] = spec.trim().split(':');
  const p = d.providers.find((x) => x.id === provider);
  if (!p) throw new Error(`"${provider}" was not found on this machine. Found: ${d.providers.map((x) => x.id).join(', ') || 'nothing'}`);
  return { provider, model: model || p.defaultModel, effort };
}

function printDetection(d: Detection): void {
  for (const p of d.providers) {
    console.log(`${p.id.padEnd(10)} ${p.label} ${p.version}  (${p.source}: ${p.command})${p.verified ? '' : '  [preset from the tool\'s docs, not tested here]'}`);
    console.log(`           models: ${p.models.map((m) => m.id || 'default').join(', ')}${p.efforts.length ? `   efforts: ${p.efforts.join(', ')}` : ''}`);
    if (p.tiers) console.log(`           auto:   ${TIERS.filter((t) => p.tiers![t]).map((t) => `${t} = ${describeChoice(p.tiers![t]!)}`).join(', ')}`);
    if (p.note) console.log(`           note: ${p.note}`);
  }
  for (const u of d.unsupported) console.log(`${'-'.padEnd(10)} ${u.label} is installed but cannot take part: ${u.reason}`);
  if (!d.providers.length) console.log('No agent tool was found.');
}

/** A cost for the list of models used: an amount on a subscription login is an estimate, not a charge. */
function costWords(u: { costUsd: number; planUsd?: number }): string {
  if (!u.costUsd) return '';
  const plan = u.planUsd ?? 0;
  if (plan >= u.costUsd - 0.005) return `, about $${u.costUsd.toFixed(2)} at API prices (on your plan, not billed)`;
  if (plan >= 0.005) return `, $${u.costUsd.toFixed(2)} (about $${plan.toFixed(2)} of it on your plan, not billed)`;
  return `, $${u.costUsd.toFixed(2)}`;
}

async function main(): Promise<number> {
  const { cmd, rest, flags } = parse(process.argv.slice(2));
  const workspace = path.resolve(String(flags.get('workspace') ?? process.cwd()));

  if (cmd === 'init') {
    const file = path.join(workspace, CONFIG_FILE);
    if (fs.existsSync(file)) {
      console.error(`${file} already exists`);
      return 1;
    }
    fs.writeFileSync(file, JSON.stringify(SAMPLE_CONFIG, null, 2) + '\n');
    console.log(`Wrote ${file}`);
    return 0;
  }
  if (cmd === 'detect') {
    printDetection(await detect());
    return 0;
  }
  if (cmd === 'clean') {
    // Every project's runs, unless one folder is named.
    const roots = flags.has('runs') ? [path.resolve(String(flags.get('runs')))] : allRunRoots();
    let n = 0;
    for (const root of roots) {
      for (const name of fs.existsSync(root) ? fs.readdirSync(root) : []) {
        const state = readState(path.join(root, name));
        if (state && state.status !== 'running' && fs.existsSync(state.sandboxRoot)) {
          await removeSandboxes(state.sandboxRoot);
          n++;
        }
      }
    }
    console.log(`Deleted the copies of ${n} run(s) under ${flags.has('runs') ? roots[0] : path.join(os.homedir(), '.agent-arena')}`);
    return 0;
  }
  if (cmd !== 'run') {
    console.log(HELP);
    return cmd === 'help' || cmd === '--help' ? 0 : 1;
  }

  const prompt = rest.join(' ').trim() || (process.stdin.isTTY ? '' : fs.readFileSync(0, 'utf8').trim());
  if (!prompt) throw new Error('Give the prompt as an argument or on stdin');
  const config = loadConfig(workspace, flags.has('config') ? path.resolve(String(flags.get('config'))) : undefined);
  // Who takes part: --agents, else the config, else one agent per tool found on this machine.
  const needDetection = flags.has('agents') || flags.has('judge') || !config.agents.length || config.judge === undefined;
  const found = needDetection ? await detect() : { providers: [], unsupported: [] };
  const taken = new Set<string>();
  if (flags.has('agents') || !config.agents.length) {
    const entries = flags.has('agents')
      ? String(flags.get('agents')).split(',').filter((s) => s.trim()).map((s) => entry(s, found))
      : autoRoster(found).agents;
    if (!entries.length) throw new Error('No agent tool was found on this machine. Install Claude Code or Codex, or list agents in the config.');
    config.agents = entries.map((e) => agentFor(found.providers.find((p) => p.id === e.provider)!, e, taken));
  }
  for (const a of config.agents) taken.add(a.id);
  if (flags.has('judge') || config.judge === undefined) {
    const e = flags.has('judge') ? entry(String(flags.get('judge')), found) : autoRoster(found).judge;
    config.judge = e ? agentFor(found.providers.find((p) => p.id === e.provider)!, e, taken, 'judge') : null;
  }
  if (flags.has('ask')) {
    const a = String(flags.get('ask'));
    if (a !== 'never' && a !== 'start' && a !== 'always') throw new Error('--ask must be never, start or always');
    config.ask = a;
  }
  if (flags.has('mode')) {
    const m = String(flags.get('mode'));
    if (m !== 'solve' && m !== 'discuss') throw new Error('--mode must be solve or discuss');
    config.mode = m;
  }
  if (flags.has('style')) {
    const s = String(flags.get('style'));
    if (s !== 'together' && s !== 'compete') throw new Error('--style must be together or compete');
    config.style = s;
  }
  if (flags.has('no-minds')) config.minds = false;
  if (flags.has('access')) {
    const a = String(flags.get('access'));
    if (a !== 'full' && a !== 'unchecked' && a !== 'restricted') throw new Error('--access must be full, unchecked or restricted');
    for (const x of config.agents) x.access = a;
    if (config.judge) config.judge.access = a;
  }
  if (flags.has('test')) config.test.command = String(flags.get('test'));
  if (flags.has('rounds')) config.maxRounds = Math.max(0, Number(flags.get('rounds')) || 0);
  if (flags.has('discuss')) {
    const v = String(flags.get('discuss')).trim().toLowerCase();
    config.discussion = v === 'unlimited' ? 'unlimited' : Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  }
  if (flags.has('subagents')) config.subagents = true;
  if (flags.has('no-subagents')) config.subagents = false;
  if (flags.has('no-talk')) config.liveTalk = false;
  if (flags.has('watch')) config.watch = 'peers';
  if (flags.has('no-watch')) config.watch = 'off';
  if (flags.has('watch-every')) {
    const sec = Number(flags.get('watch-every'));
    if (!(sec > 0)) throw new Error('--watch-every takes a number of seconds above 0');
    config.watchEverySec = sec;
  }
  if (flags.has('grace')) {
    const g = Number(flags.get('grace'));
    if (!(g >= 0) || g > 100) throw new Error('--grace takes a number from 0 to 100');
    config.grace = g;
  }
  if (flags.has('no-peer-vote')) config.peerVote = false;
  if (flags.has('no-judge')) config.judge = null;
  if (flags.has('no-writeup')) config.writeup = false;
  if (flags.has('no-branch')) config.branch = false;
  if (flags.has('lead')) config.lead = String(flags.get('lead'));
  if (flags.has('route')) {
    for (const pair of String(flags.get('route')).split(',').filter((x) => x.trim())) {
      const [job, tier] = pair.split('=').map((x) => x.trim());
      if (!JOBS.includes(job as Job) || !TIERS.includes(tier as Tier)) throw new Error(`--route takes step=strength pairs (steps: ${JOBS.join(', ')}; strengths: ${TIERS.join(', ')}), not "${pair}"`);
      config.routing[job as Job] = tier as Tier;
    }
  }

  const runId = newRunId();
  const runDir = path.join(flags.has('runs') ? path.resolve(String(flags.get('runs'))) : projectRuns(workspace), runId);
  const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
  // --attach a.png,notes/ : files and folders given to every agent along with the prompt.
  const attachments = String(flags.get('attach') ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((p) => {
    const full = path.resolve(p);
    if (!fs.existsSync(full)) throw new Error(`--attach: ${p} does not exist`);
    return { name: path.basename(full), path: full };
  });
  const talk = flags.has('talk');
  if (talk && config.agents.filter((a) => a.enabled !== false).length < 2) throw new Error('--talk needs at least two agents');
  const arena = new Arena({ workspace, runDir, config, prompt, runId, interactive, attachments, talk, limitsFile: defaultLimitsFile() });
  const quiet = flags.has('quiet');
  const seen = new Set<string>();
  let asking = 0;
  // In a terminal, a line typed while the agents work is a message to them: `text`, or `@agent-id text`.
  let notes: readline.Interface | undefined;
  const listen = (): void => {
    if (!interactive || notes) return;
    notes = readline.createInterface({ input: process.stdin });
    notes.on('line', (line) => {
      const m = /^@(\S+)\s+([\s\S]+)$/.exec(line.trim());
      const note = m ? arena.say(m[2], m[1]) : arena.say(line);
      if (note) console.log(`(sent to ${note.to === 'all' ? 'every agent' : note.to})`);
    });
  };
  listen();
  arena.on('event', (e: ArenaEvent) => {
    if (e.type === 'state' && e.state.pending && e.state.pending.askedAt !== asking) {
      asking = e.state.pending.askedAt;
      const pending = e.state.pending;
      void (async () => {
        notes?.close();
        notes = undefined;
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        const answers: Record<string, string> = {};
        console.log('\nThe judge has questions for you (press Enter to leave one to the agents):');
        for (const q of pending.questions) {
          console.log(`\n  ${q.question}${q.why ? `\n  (${q.why})` : ''}`);
          q.options.forEach((o, i) => console.log(`    ${i + 1}. ${o}${o === q.recommended ? '  (recommended)' : ''}`));
          const raw = (await rl.question('  > ')).trim();
          const n = Number(raw);
          answers[q.id] = Number.isInteger(n) && n >= 1 && n <= q.options.length ? q.options[n - 1] : raw;
        }
        rl.close();
        arena.answer(answers);
        listen();
      })();
    }
    if (e.type === 'stream') {
      if (quiet && e.item.kind !== 'phase' && e.item.kind !== 'error') return;
      // A teammate's thought on its way to this one is told in the lane it came from already.
      if (e.item.kind === 'mind') return;
      // What another agent says about this one's work is read whole, like a message of its own.
      const whole = e.item.kind === 'text' || e.item.kind === 'peer';
      const text = whole ? e.item.text : e.item.text.split('\n')[0].slice(0, 220);
      const lead = e.item.kind === 'text' ? '' : e.item.kind === 'peer' ? `${e.item.from ?? 'another agent'}, after looking at its work: ` : e.item.kind + ': ';
      console.log(`[${e.agentId}] ${lead}${text}`);
      return;
    }
    if (e.state.brief && !seen.has('brief')) {
      seen.add('brief');
      console.log(`\n${e.state.title ? e.state.title + '\n' : ''}${e.state.brief}${e.state.start && !e.state.start.gone ? `\n(branch ${e.state.start.name})` : ''}${e.state.away ? '\n(in a folder of its own: this has nothing to do with your project)' : ''}\n`);
    }
    for (const p of e.state.phases) {
      const key = `${p.name}/${p.round}/${p.status}`;
      if (seen.has(key)) continue;
      seen.add(key);
      console.log(`== ${p.name}${p.round ? ' (round ' + p.round + ')' : ''}: ${p.status}${p.note ? ' - ' + p.note : ''}`);
    }
  });
  process.on('SIGINT', () => arena.stop());

  console.log(`Run ${runId}\nRecord: ${runDir}\n`);
  if (interactive) console.log('Type a line and press Enter at any time to tell the agents something (start it with @agent-id for one agent).\n');
  const state: RunState = await arena.run();
  notes?.close();
  // Only the latest copies are kept: older ones would fill the disk.
  await pruneCopies(path.dirname(runDir)).catch(() => []);
  console.log('\n' + '='.repeat(60));
  console.log(`Status: ${state.status}${state.error ? ' - ' + state.error : ''}`);
  if (state.candidates.some((c) => c.test)) console.log('\n' + scoreboardText(state.candidates) + '\n');
  for (const c of state.candidates) {
    console.log(`${c.id} (${c.author}, ${c.status}): ${c.changedFiles.length} files, +${c.insertions} -${c.deletions}${c.patchFile ? '  ' + c.patchFile : ''}`);
  }
  if (state.cards?.length) {
    const who = (id?: string): string => state.agents.find((a) => a.id === id)?.label ?? (id === 'user' ? 'you' : id ?? '');
    console.log('\nThe board:');
    for (const c of state.cards) console.log(`  ${c.n}. ${c.title} (${who(c.by)}'s idea${c.who ? `, ${who(c.who)} on it` : ''}): ${c.status}${c.result ? `. ${c.result.replace(/\s+/g, ' ')}` : ''}`);
  }
  if (state.reply) console.log(`\n${state.reply.text}`);
  if (state.kind === 'talk') {
    const name = (id: string): string => (id === 'user' ? 'You' : state.agents.find((a) => a.id === id)?.label ?? id);
    for (const m of state.talk ?? []) console.log(`\n${name(m.from)}${m.to && m.to !== 'all' ? ' to ' + name(m.to) : ''}:\n${m.text}`);
    const o = state.outcome;
    if (o) {
      console.log(`\nSummed up by ${name(o.by)}:\n${o.text}`);
      if (o.agreed.length) console.log('Agreed:\n' + o.agreed.map((x) => '  - ' + x).join('\n'));
      if (o.open.length) console.log('Still open:\n' + o.open.map((x) => '  - ' + x).join('\n'));
      if (o.recommend) console.log(`Recommended: ${o.recommend}`);
      if (o.act) console.log(`To carry it out, run: arena run ${JSON.stringify(o.act)}`);
    }
  }
  const v = state.verdict;
  if (v) {
    console.log(`\nWinner: ${v.winner} (decided by ${v.decidedBy}${v.consensus ? ', agents agreed' : ''})\n${v.reasons}`);
    if (v.risks.length) console.log('Risks:\n' + v.risks.map((r) => '  - ' + r).join('\n'));
    if (v.followups.length) console.log('Next:\n' + v.followups.map((r) => '  - ' + r).join('\n'));
    const winner = state.candidates.find((c) => c.id === v.winner);
    if ((state.mode === 'discuss' || state.style === 'together') && winner) console.log('\n' + winner.summary);
    const w = state.writeup;
    if (w) console.log(`\nCommit message (written by ${w.by} with ${w.model}):\n${w.commit}\n\nPull request: ${w.title}\n${w.body}`);
    if (state.branch) console.log(`\nThe result is on the branch ${state.branch.name}${state.branch.withUncommitted ? ' (its first commit holds what was uncommitted when the run began)' : ''}. Your files and your current branch are unchanged.`);
    if ((flags.has('apply') || config.apply === 'auto') && winner?.patchFile) {
      const r = await applyToWorkspace(workspace, winner.patchFile);
      console.log(r.ok ? `\nApplied ${winner.id} to ${workspace}: ${r.how}` : `\nCould not apply ${winner.id}: ${r.error}`);
      if (!r.ok) return 1;
    }
  }
  const used = state.agents.flatMap((a) => (a.models ?? []).map((m) => `  ${a.id.padEnd(24)} ${m.model.padEnd(24)} ${m.jobs.join(', ')}: ${m.usage.turns} turn${m.usage.turns === 1 ? '' : 's'}${costWords(m.usage)}`));
  if (used.length) console.log(`\nModels used:\n${used.join('\n')}`);
  console.log(`\nSandboxes: ${state.sandboxRoot}`);
  return state.status === 'done' ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (e: Error) => {
    console.error(e.message);
    process.exit(2);
  },
);
