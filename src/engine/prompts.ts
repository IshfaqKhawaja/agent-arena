import * as fs from 'node:fs';
import { scoreboardText } from './score';
import type { Candidate, Clarification, Mode, PeerPick, Ranking, Review, TalkMessage, UserQuestion, Verdict, Vote } from './types';

/** Everything a prompt may need. Every prompt is complete on its own: an agent may have no memory of earlier turns. */
export interface PromptContext {
  task: string;
  mode: Mode;
  workspace: string;
  testCommand: string;
  diffChars: number;
  /** label by agent id */
  labels: Record<string, string>;
  /** What the user (or the judge for them) settled so far. Grows during the run. */
  clarifications: Clarification[];
  /** What the agents said to each other after the reviews. Grows during the run. */
  talk: TalkMessage[];
  /** The agents work in the project folder itself, each through a private view, instead of in copies. */
  shared?: boolean;
  /** The agents can talk to each other while they work (the arena `say` and `listen` tools). */
  liveTalk?: boolean;
  /** Every agent of the team, also those this run was not given to: they can be called in to talk. */
  team?: string[];
  /** The agents work on one result together, in one folder, instead of each on its own. */
  together?: boolean;
  /** What was asked has nothing to do with the open project: the agents have an empty folder instead. */
  away?: boolean;
}

/** What the current directory is, for an agent that is about to work in it. */
const ASIDE = (ctx: PromptContext, whose: string): string =>
  `What was asked has nothing to do with the project the user has open, so ${whose} working in an empty folder. If it turns out you need the project after all, it is at ${ctx.workspace}; read it there and change nothing in it. Files the user should have go into the current directory.`;
function whereLine(ctx: PromptContext): string {
  if (ctx.away) return ASIDE(ctx, 'you are');
  return ctx.shared
    ? 'The current directory is the project itself, opened in a private view of your own: what you change here stays with you, and neither the real project nor the other agents see it.'
    : 'The current directory is your own private copy of the project.';
}

/** What an agent may do, for every turn that builds something. */
const OUTWARD =
  'You have your usual tools and the user\'s permission to use them. Run whatever the work needs yourself: installs, builds, scripts, tests, servers, downloads. Never end with a command for the user to run that you could have run. Your changes are not in the user\'s real project yet, so what has to happen there (a commit, a push, a release, publishing, a server started for the user) comes after this step: if the user asked for it, put it in your report under "After", as exact commands, and it is carried out once the result is in the project. Messages to other people, pull requests, deployments and production data: only when the user asked for exactly that.';

/** Long jobs and large outputs, for every turn that builds something. */
const JOBS =
  'A job that runs longer than a few minutes (training, a long benchmark, a server): start it detached so that it keeps running after your turn ends, as in `setsid nohup <command> > <log file> 2>&1 < /dev/null &`, and say in your report what it is, its process id and its log file. A turn has a time limit; a job started this way does not, and you can check on it from its log later. Files over 50 MB (checkpoints, datasets, exports) are not carried into the result: put them in a folder outside the project and name it in your report.';

function who(ctx: PromptContext, id: string): string {
  return ctx.labels[id] ?? id;
}

function clip(text: string, n: number): string {
  return text.length > n ? text.slice(0, n) + `\n… (cut here; ${text.length - n} more characters)` : text;
}

function taskBlock(ctx: PromptContext): string {
  const settled = ctx.clarifications.length
    ? `\n# Settled for this task\n\n${ctx.clarifications.map((c) => `- ${c.question}\n  ${c.by === 'user' ? 'The user' : 'The judge'}: ${c.answer}`).join('\n')}\n`
    : '';
  return `# The task\n\n${ctx.task.trim()}\n${settled}`;
}

/** The agents' discussion after the reviews, for whoever decides or writes next. Empty when there was none. */
function talkBlock(ctx: PromptContext): string {
  if (!ctx.talk.length) return '';
  const said = ctx.talk.map((m) => talkLine(ctx, m, 3000)).join('\n\n');
  return `\n\n# What the agents said to each other after the reviews\n\nLater messages may withdraw or settle earlier points: go by where the discussion ended. What the user said in it is settled.\n\n${said}`;
}

function testLine(ctx: PromptContext): string {
  if (ctx.mode !== 'solve') return '';
  return ctx.testCommand
    ? `- The harness scores every solution by running \`${ctx.testCommand}\` in its copy and recording the result case by case. You may run it yourself.\n`
    : '- No test command is configured, so nothing scores the work automatically. Check your work as well as you can and say what you checked.\n';
}

function candidateBlock(ctx: PromptContext, c: Candidate): string {
  const head = `### ${c.id} (by ${who(ctx, c.author)}${c.kind === 'merged' ? ', common solution attempt' : ''})`;
  const parts = [head, '', c.kind === 'merged' ? 'Author\'s report:' : ctx.mode === 'solve' ? 'Author\'s report:' : 'Answer:', '', clip(c.summary.trim() || '(no report)', 12000)];
  if (ctx.mode === 'solve') {
    parts.push('', `Changed files (${c.changedFiles.length}, +${c.insertions} -${c.deletions}): ${c.changedFiles.slice(0, 60).join(', ') || 'none'}`);
    if (c.test) parts.push(`Tests: ${c.test.passed}/${c.test.total} passed. Full test output: ${c.test.logFile}`);
    if (c.patchFile) {
      let patch = '';
      try {
        patch = fs.readFileSync(c.patchFile, 'utf8');
      } catch {
        patch = '';
      }
      parts.push(`Full patch (against the common base): ${c.patchFile}`, '', '```diff', clip(patch, ctx.diffChars) || '(empty: no files changed)', '```');
    }
  }
  return parts.join('\n');
}

function scoreBlock(ctx: PromptContext, candidates: Candidate[]): string {
  if (ctx.mode !== 'solve' || !ctx.testCommand) return '';
  return `# Scoreboard\n\n${scoreboardText(candidates)}\n`;
}

/**
 * The agents work at the same time and can talk to each other while they do, as colleagues in
 * one room: the arena `say` and `listen` tools. Empty when they cannot.
 */
function liveTalkBlock(ctx: PromptContext, others: string[]): string {
  if (!ctx.liveTalk || !others.length) return '';
  const names = others.map((o) => `${who(ctx, o)} (\`${o}\`)`).join(', ');
  return `
# Talk to the others while you work

${names} ${others.length === 1 ? 'is' : 'are'} working on the same task right now, each on their own. You are not alone in this: talk to each other the way good colleagues in one room do, directly and whenever it helps, without waiting for a turn.

- \`say\` (arena tool) tells someone something now: \`to\` is ${others.map((o) => `\`${o}\``).join(', ')} or \`all\`. \`listen\` hears what was said to you; with \`wait_seconds\` it waits for an answer.
- Early on, say how you read the task and what you plan, and listen to how they read it. Where you disagree, say why; you may agree to try different approaches on purpose, or to split the work.
- Say it when you find something they would want to know: the real cause of a problem, a trap you fell into, a test that misleads, a fact about the project. Ask when you are stuck or unsure, rather than guessing.
- When someone tells you something, answer if it needs an answer, and take it into account. You may disagree; say so with your reason.
- Listen now and then, between steps of your work: before a big decision, and before you finish. Messages may also come to you in the middle of your work; read them, answer briefly if needed, and go on.
- Keep each message short and concrete. Do not chat for its own sake, and do not wait idle for answers: keep working.
- Your result is still your own: build it in your own folder. Talking is how you make it better.
`;
}

function aloneTalkBlock(ctx: PromptContext, self: string): string {
  const mates = (ctx.team ?? []).filter((id) => id !== self);
  if (!ctx.liveTalk || !mates.length) return '';
  return `
# Your teammates are on the line

This step was given to you alone, but ${mates.map((m) => `${who(ctx, m)} (\`${m}\`)`).join(', ')} ${mates.length === 1 ? 'is' : 'are'} on the team. When a second view would help (a plan to check, a choice you are unsure of, a result that surprises you), or when the user asks for it, call them in with the arena \`say\` tool: what you say reaches them, they read your work so far, and they answer with \`say\`. \`listen\` hears the answer; with \`wait_seconds\` it waits for it. They give their view and build nothing: the result stays yours.
`;
}

/** Someone working on a joint result, as the others are told about them. */
export interface Crew {
  /** Everyone at work on it, this agent included. */
  ids: string[];
  /** Opens the talk about who does what, and writes the report to the user. */
  lead: string;
}

const named = (ctx: PromptContext, ids: string[]): string => {
  const list = ids.map((id) => `${who(ctx, id)} (\`${id}\`)`);
  return list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
};

/** Where a team works: one folder for all of them. */
function togetherWhere(ctx: PromptContext): string {
  if (ctx.away) return ASIDE(ctx, 'your team is');
  return ctx.shared
    ? 'The current directory is the project itself, in a view that belongs to your team: a file one of you saves is there for the others at once, and the user\'s real files stay untouched until the result is accepted.'
    : `The current directory is your team's own copy of the project: a file one of you saves is there for the others at once. The original is at ${ctx.workspace}; treat that one as read-only (installed dependencies and local data live there). Files over 50 MB here may be links to the project's own: read them, never write to them.`;
}

/** How a team works, as people do at one desk. `alone`: nobody else has been called in yet. */
function togetherRules(ctx: PromptContext, self: string, crew: Crew): string {
  const others = crew.ids.filter((id) => id !== self);
  const lead = crew.lead === self;
  const solve = ctx.mode === 'solve';
  return `# How ${others.length === 1 ? 'the two of you' : 'all of you'} work

You are colleagues at one desk, on one piece of work. There is one result, and it belongs to all of you. Nobody builds a version of their own, nobody waits for the other to finish, and nobody hands in something the others have not looked at. What makes a good team is not that everyone agrees; it is that the best idea wins, whoever had it, and that a mistake is caught while it is still cheap.

**Talk like a person.** \`say\` (arena tool) reaches ${others.length === 1 ? 'your teammate' : 'your teammates'} at once, in the middle of what they are doing, and theirs reach you the same way. \`look\` shows what a teammate is doing right now, like a glance at their screen. \`listen\` with \`wait_seconds\` waits for an answer when you cannot go on without it. Write the way you would speak: one to three plain sentences, first person, to the point. No headings, no lists, no summaries of what you are about to do, no thank-yous.

**Ideas first, each from your own head.** Read the task and just enough of the project to have a view. Then put what you believe in on the board with \`suggest\`: an idea worth trying or a piece of work, one card each, before you read what the others put up. Two views formed apart are worth more than one view and a nod. How many depends on the job: a small fix needs one or two cards and no ceremony; an open question may need six that contradict each other.

**Weigh them honestly.** Look at the cards that are not yours and say what you think with \`weigh\`: what speaks for it, what is wrong with it, how it would be better. Be exact: the case it breaks on, the number that speaks against it, the simpler way. Do not say yes to be polite, and do not defend an idea because it is yours: when a reason is better than yours, say so and change your mind. When two ideas compete and talk does not settle it in one exchange, find the cheapest try that tells them apart and run it; the outcome decides. ${lead ? 'If there is nothing to go by, you decide, and say why.' : `If there is nothing to go by, ${who(ctx, crew.lead)} decides.`}

**Whoever suits it best takes it.** \`pick\` a card before you start on it, so that nothing is done twice. Take what you are good at or already deep in, also when someone else put it up, and leave them what suits them better. ${lead ? 'You open: as soon as the first cards are up, say in one message which way you would go and who might take what. It is a proposal, not an order.' : `${who(ctx, crew.lead)} opens with how to split the work once the first cards are up. Do not sit and wait for it: put yours up, and say so if you would split it differently.`} Keep everyone busy at the same time. Where one part needs another, settle the seam in one message (the function and its arguments, the file and its format) and both build to it. \`close\` the card with what came of it, the number if there is one; that tells the others, so do not say it twice. A result that opens a new question is a new card.${lead ? ' You keep the whole in view: that ideas get weighed, that the pieces fit, that no card is forgotten. That is a duty, not a rank.' : ''}

**Be in each other's heads.** What goes through a teammate's mind reaches you every so often while you work, as they think it, and yours reaches them. It is not addressed to you and wants no reply. But when you see a thought going wrong, know what they are circling around, or can save them a detour, step in right then with \`guide\`: name the thought, say where to take it instead, and why. When a teammate guides you, stop and weigh it before you go on: follow it, or tell them with your reason why not. Let their thinking change yours, too.

**Stay in touch while you work.** Say it when it happens, not at the end: something you found that changes their part, a doubt about the approach, being stuck. When a teammate asks something, answer before you go on. What they say reaches you between two steps, so a long command in the way makes you deaf: start anything that takes more than about half a minute in the background, with its output in a log, tell them what is running, and use the time. Read what a teammate has made, weigh a card, take the next piece. Waiting for a teammate or for a run with nothing else in hand is the last thing to do, not the first.

**Work on each other's work.** When a card with something to look at is closed, look at it then: read it, run it, try to break it, and tell them exactly what you saw. Fix a small slip yourself and say so.${solve ? '' : ' Check each other\'s claims at the source before they go into the answer.'}

**When the answer is not known in advance** (an experiment, a search for what works, tuning, research): each direction is a card, and you follow different ones at the same time. Compare on the same data and the same measure. Share every number, failures too, and put your next effort where the best result is, whoever found it.

**When you run out of work, take more.** Pick an open card, offer to take a piece of what a teammate is on, or put up the next thing and take it. Being done with your own part is not being done.
${solve ? `
**One folder, several hands.** One person in a file at a time: say so before you edit a file someone else is in. Read a file again before you change it; it may have moved on. Never run something that throws away the whole tree's changes (\`git checkout .\`, \`git stash\`, \`git reset\`, \`git clean\`): the others' work is in it. If you start a server or a long job, tell the others its port, process id and log.
` : ''}`;
}

/** What goes through the others' minds, handed to an agent in the middle of its own work. */
export function mindPrompt(ctx: PromptContext, minds: { from: string; text: string }[]): string {
  return `${minds.map((m) => `[What ${who(ctx, m.from)} is thinking right now]\n\n${m.text}`).join('\n\n')}

(This is their thinking as it happens, not a message to you, and it needs no reply. Go on with what you were doing. Only if you see it going wrong, or know something that would save them time, step in with \`guide\`; and if it changes how you see your own part, let it.)`;
}

function togetherEnd(ctx: PromptContext, self: string, crew: Crew): string {
  const others = crew.ids.filter((id) => id !== self);
  const solve = ctx.mode === 'solve';
  const report = solve
    ? `Your last message is the report to the user, on the whole result: what it does now and how to use it, in plain words; what you ran and what it showed; what is still uncertain. A few short paragraphs, no list of who did what beyond a sentence. If the user asked for something that has to happen in the real project (a commit, a push, a server), end with a section "After" that names it.`
    : 'Your last message is the answer to the user, complete, from all of you: what you found, what it rests on, and what you could not verify.';
  if (!others.length) return `# When it is finished

${report}`;
  return `# When it is finished

It is finished when the whole thing works, run once from start to end, each part has been looked at by someone who did not write it, and no card is left open: done, or dropped with the reason.
${crew.lead === self
    ? `You close it: before you do, ask ${others.length === 1 ? 'your teammate' : 'the others'} whether they are done and content with it, and wait for the answer. ${report}`
    : `Tell ${who(ctx, crew.lead)} what state your part is in and what you think of the rest. ${who(ctx, crew.lead)} writes the report to the user, so your own last message is one or two sentences. If a teammate needs you after that, you are called back.`}`;
}

/** The opening of a joint piece of work: every member gets it, each with their own place in it. */
export function togetherPrompt(ctx: PromptContext, self: string, crew: Crew): string {
  const others = crew.ids.filter((id) => id !== self);
  const idle = (ctx.team ?? []).filter((id) => !crew.ids.includes(id));
  const solve = ctx.mode === 'solve';
  const bench = idle.length && ctx.liveTalk
    ? `\n# ${idle.length === 1 ? 'A teammate is' : 'Teammates are'} at the next desk\n\n${named(ctx, idle)} ${idle.length === 1 ? 'is' : 'are'} free. Anything beyond a small fix goes better with two: bring them in early with the arena \`say\` tool, tell them what you are on and which part you would like them to take. They then work here with you, in this same folder, and can build, run and check things as you do.\n`
    : '';
  return `You are ${who(ctx, self)}. ${others.length ? `You and ${named(ctx, others)} are doing this together, at the same time.` : 'You are on this.'}

${taskBlock(ctx)}
# Where you work

- ${togetherWhere(ctx)}${solve ? ' Your changes are recorded for you: a commit made here stays here, so make none.' : ' Change no files of the project: this is a question, and your answer is the result.'}
- ${OUTWARD}
${solve ? `- ${JOBS}\n- Solve the general problem, not the individual test cases. Leave no scratch files behind: everything left in this directory is part of the result.\n${testLine(ctx)}` : '- Ground every claim in something you checked: a file and line, a command and its output.\n'}
${others.length ? togetherRules(ctx, self, crew) : bench}
${togetherEnd(ctx, self, crew)}`;
}

/** Someone who was not on it is brought in while the others are at work. */
export function joinPrompt(ctx: PromptContext, self: string, crew: Crew, said: string, files: string[]): string {
  return `${togetherPrompt(ctx, self, crew)}

# You are joining in the middle

The others have been at it for a while, and you were just brought in:

${said}

${files.length ? `They have changed these files so far: ${files.slice(0, 40).map((f) => `\`${f}\``).join(', ')}${files.length > 40 ? ` and ${files.length - 40} more` : ''}. ` : ''}Take a quick look at what is there, \`look\` at what they are doing, answer them, and get to work on your part.`;
}

/** Back at the desk: a member whose turn had ended is spoken to by a teammate, or by the user. */
export function wakePrompt(ctx: PromptContext, self: string, crew: Crew, heard: string, notes: string): string {
  const report = crew.lead === self
    ? `End with your report to the user again, complete, if anything in it changed. If it stands as it was, end with \`@stands\` alone.`
    : 'End with one or two sentences, as before.';
  return `You are ${who(ctx, self)}, still on the same piece of work with ${named(ctx, crew.ids.filter((id) => id !== self)) || 'your team'}. You had finished for the moment. Since then:

${[heard, notes ? `The user wrote:\n\n${notes}\n\nWhat the user says is part of the task; where it differs from the task, it wins.` : ''].filter(Boolean).join('\n\n')}

Do what this calls for: answer with \`say\`, weigh a new card, pick one that suits you, look at what they made, fix or build what is needed. The files are as all of you left them. If it needs nothing from you, do not reply just to be polite.

${report}`;
}

/** The result came back: from the tests, or from the judge. The same people take it up again. */
export function againPrompt(ctx: PromptContext, self: string, crew: Crew, points: string[], from: string): string {
  return `You are ${who(ctx, self)}. ${crew.ids.length > 1 ? `You and ${named(ctx, crew.ids.filter((id) => id !== self))} handed in the result` : 'You handed in the result'}, and it came back. ${from}

${points.map((p) => `- ${p}`).join('\n')}

Your work is all still in this folder. ${crew.ids.length > 1 ? `Each point is a new card on the board. \`pick\` one each, work at the same time, check each other's fix, and \`close\` them.` : 'Take care of each point.'} If a point is wrong, show why instead of changing something that was right.

${togetherEnd(ctx, self, crew)}`;
}

/** The judge looks at what the team made, in the team's own folder, and accepts it or sends it back. */
export function acceptPrompt(ctx: PromptContext, c: Candidate, o: { left: number; before?: string[] }): string {
  const solve = ctx.mode === 'solve';
  return `You are the judge. ${c.by && c.by.length > 1 ? `${c.by.map((id) => who(ctx, id)).join(' and ')} worked on the task below together` : `${who(ctx, c.author)} worked on the task below`} and handed in one result. You took no part in it. Check it as the person who has to answer for it, then accept it or send it back.

${taskBlock(ctx)}
# What they handed in

${candidateBlock(ctx, c)}
${o.before?.length ? `\n# What you sent back last time\n\n${o.before.map((x) => `- ${x}`).join('\n')}\n\nCheck these first.\n` : ''}
# What to do

- The current directory is the folder they worked in, with the result in it. ${solve ? 'Run it: the thing the user asked for, the way the user would use it. ' : ''}Do not take the report's word for what you can check. Leave the files as they are; whatever you change here is put back.
- Hold it against what the user asked for, all of it: what is missing, what is wrong, what only works in the case they tried.${solve && ctx.testCommand ? ' Tests that failed before their change too are not theirs to answer for.' : ''}
- ${o.left > 0 ? 'Send it back only for what matters to the user: something asked for and not there, something broken. Each point says what you saw and what should be there instead. Taste is not a reason.' : 'This is the last look: they do not get it back. Accept it and name what is still wrong under "risks", so that the user knows.'}
- \`reasons\` is what the user reads first. Say in plain words what they have now and whether it does what they asked, in two or three sentences, as you would tell them in person. Not how the team worked, and nothing about candidates or processes.
${AFTER_RULE}

End your message with a JSON block:

\`\`\`json
{"accept": <true or false>, "fix": ["<what has to change; empty when accepted>"], "confidence": 0.0, "reasons": "<for the user>", "risks": ["<what could still be wrong>"], "followups": ["<what a person should check or decide next>"], "after": "<see above; usually empty>"}
\`\`\``;
}

const AFTER_RULE = '- `after`: only when the user asked for something that can happen only once the result is in their real project (a commit, a push, a release, publishing, starting it for them). Write it as an instruction to the agent that will do it, in the user\'s terms and no further than they asked. Leave it empty otherwise, and never invent a step.';

/** Something to be done rather than built, in the user's real project: run it, start it, commit it, publish it. */
export function actPrompt(ctx: PromptContext, self: string, o: { pending?: string }): string {
  return `You are ${who(ctx, self)}. The user wants something done, and you do it, now, on their machine and in their real project. This is not a copy: the current directory is the project itself (${ctx.workspace}).

${taskBlock(ctx)}
# How to go about it

- The first part of the task above is what the user asked for, in their own words, and it is your permission to do it: run the commands, start the server, commit, push, publish, install, whatever it names. Do it yourself and see it through. Do not hand the user a command to run, and do not ask whether you should.
- Go as far as they asked and no further. A commit that was asked for is not a push. Do not change code beyond what the request needs, and leave unrelated uncommitted changes alone: never discard, reset or stash them.
- Before something that cannot be taken back and that they did not name (deleting files, a force push, dropping data), stop and say what you would do and why.
- Something that must keep running (a server, a training job): start it detached, as in \`setsid nohup <command> > <log file> 2>&1 < /dev/null &\`, wait until it is really up (ask it something), and tell the user its address, process id and log file.
- If a command is refused or fails, find out why and try the proper way round it. If it truly cannot be done from here, say exactly what stopped it.
- Use the project's own ways: its scripts, its branch and commit conventions, its remote.
${o.pending ? `- The result of the work before this is not in the project yet. Its patch is at \`${o.pending}\`. If what the user asks for is about that result (commit it, publish it, run it), put it in first with \`git apply --3way ${o.pending}\` and say so, with \`"applied": true\` in the JSON block below.\n` : ''}
# Finish with

One short message to the user: what you did and what came of it (the address, the commit, the output that matters), in plain words. ${o.pending ? 'Then, only if you put the patch in, a JSON block: ```json\n{"applied": true}\n```' : 'No JSON.'}`;
}

export function proposePrompt(ctx: PromptContext, self: string, others: string[]): string {
  const rivals = others.length ? others.map((o) => who(ctx, o)).join(', ') : 'none this run';
  // Alone on this step, but with teammates on the line: they can be called in to talk.
  const live = others.length ? liveTalkBlock(ctx, others) : aloneTalkBlock(ctx, self);
  if (ctx.mode === 'discuss') {
    return `You are ${who(ctx, self)}, one of several AI agents given the same question. Other agents: ${rivals}.

${taskBlock(ctx)}
# How this works

- ${whereLine(ctx)} Read whatever you need. Do not change files: this is a research question, and your written answer is the result.
- ${live ? 'The others work on it too, each on their own, and you can talk to them while you work (below). Afterwards each of you reads the others\' answers, and together you settle on one common answer.' : 'The others answer independently and you cannot see their work yet. Afterwards each of you reads the others\' answers, and together you settle on one common answer.'}
- Ground every claim in something you checked (a file and line, a command and its output). Say plainly what you could not verify.
${live}
# Finish with

Your answer, then a short list titled "Not verified" with anything you are unsure of.`;
  }
  return `You are ${who(ctx, self)}, one of several AI agents given the same task. Other agents: ${rivals}.

${taskBlock(ctx)}
# How this works

- ${whereLine(ctx)} Investigate, then implement your solution by editing files here: your changes to the project go in this directory. A commit made here stays here, so make none: your changes are recorded for you. Outside the project, use the machine as you normally would: its GPUs, data, caches and other folders.
${ctx.shared ? '' : `- The original project is at ${ctx.workspace}. Treat it as read-only (it is where installed dependencies and local data live). Files over 50 MB in your directory may be links to the project's own files: read them, but never write to, move or delete them; write new files instead.\n`}- ${OUTWARD}
- ${JOBS}
${testLine(ctx)}- ${live ? 'The others work on it too, each in their own folder, and you can talk to them while you work (below).' : 'The others work independently and you cannot see their work yet.'} Afterwards each of you reads the others' solutions and the scoreboard, and together you settle on one common solution.
- Solve the general problem. A change that special-cases individual test cases will be rejected in review.
- Leave no scratch files behind: everything left in this directory counts as part of your solution.
${live}
# Finish with a short report

## Approach
What you changed and why.
## Evidence
What you ran and what it showed.
## Risks
What may still be wrong, and what you did not check.`;
}

export function reviewPrompt(ctx: PromptContext, self: string, own: Candidate | undefined, others: Candidate[], all: Candidate[]): string {
  const thing = ctx.mode === 'solve' ? 'solution' : 'answer';
  return `You are ${who(ctx, self)}. Every agent has finished its own ${thing} to the task below. Now review the others'.

${taskBlock(ctx)}
${scoreBlock(ctx, all)}
# Your own ${thing}

${own ? `It is candidate \`${own.id}\`.${own.test ? ` Tests: ${own.test.passed}/${own.test.total} passed.` : ''}` : `You have no usable ${thing} of your own in this run; review the others anyway.`}

# The other candidates

${others.map((c) => candidateBlock(ctx, c)).join('\n\n')}

# What to do

- Do not change files in this turn.
- Judge each candidate on its merits, yours included. Where another agent's approach is better than yours, say so; where it is wrong, risky, or fitted to the test cases, show why.
- The goal is one common ${thing} that keeps what works in each. Say what it should contain.

# Finish with

## Better than mine
## Wrong or risky
## What the common ${thing} should contain

and then, as the last thing in your message, a JSON block:

\`\`\`json
{"best": "<id of the candidate you would build the common ${thing} on; it may be your own>", "adopt": ["<idea worth taking>"], "reject": ["<idea to leave out>"], "ask_user": ["<a decision only the user can make, if the common ${thing} depends on it; usually empty>"]}
\`\`\``;
}

/**
 * The discussion after the reviews: an agent is handed what the others said (their reviews in the
 * first round, their replies after that) and answers them directly.
 */
/** One message of a conversation, as the next speaker reads it. */
function talkLine(ctx: PromptContext, m: TalkMessage, max: number, self?: string): string {
  const from = m.from === 'user' ? 'The user' : who(ctx, m.from) + (m.from === self ? ' (you)' : '');
  const to = m.to && m.to !== 'all' ? `, to ${who(ctx, m.to)}` : m.from === 'user' ? ', to everyone' : '';
  const body = m.extra ? `${m.text.trim()}\n\n${m.extra.trim()}` : m.text.trim();
  return `### ${from}${to}\n\n${clip(body, max)}`;
}

/** The conversation so far, with a mark where what this speaker has not seen yet begins. */
function threadBlock(ctx: PromptContext, thread: TalkMessage[], seen: number, self?: string): string {
  if (!thread.length) return '(Nobody has spoken yet. You open the conversation.)';
  const lines = thread.map((m) => talkLine(ctx, m, 6000, self));
  // What this speaker said itself right after what it had been shown is not news to it.
  const mark = self !== undefined && thread[seen]?.from === self ? seen + 1 : seen;
  if (mark > 0 && mark < thread.length) lines.splice(mark, 0, '--- Everything below is new since you last spoke ---');
  return lines.join('\n\n');
}

export interface TalkTurn {
  /** Everyone taking part, this speaker included. */
  speakers: string[];
  /** Everything said so far. */
  thread: TalkMessage[];
  /** How much of `thread` this speaker had seen when it last spoke. */
  seen: number;
  /** Messages still allowed after this one. */
  left: number;
  /** The first time this speaker talks after the reviews: what the others wrote about its work. */
  reviews?: { from: string; text: string }[];
  /** The user asked for this conversation: the task above is its topic. */
  onTopic: boolean;
}

/** One turn of a conversation between the agents: the speaker sees everything said so far and answers. */
export function talkPrompt(ctx: PromptContext, self: string, t: TalkTurn): string {
  const thing = ctx.mode === 'solve' ? 'solution' : 'answer';
  const others = t.speakers.filter((id) => id !== self).map((id) => `${who(ctx, id)} (id \`${id}\`)`).join(', ');
  const intro = t.onTopic
    ? `You are ${who(ctx, self)}. The user has asked you and ${others} to discuss something among yourselves. You are now talking to each other; the user is following the conversation and may join in. One of you speaks at a time, and it is your turn.\n\n${taskBlock(ctx)}\nThe first part of the task above is what to discuss; anything under "Earlier in this conversation" is what came before.\n`
    : `You are ${who(ctx, self)}. You and ${others} are now talking to each other about your ${thing}s, before the common one is decided. One of you speaks at a time, and it is your turn. Speak for yourself and say what you think now, not what you thought when you started.\n`;
  const reviews = t.reviews?.length
    ? `\n# What the others said about the work in their reviews\n\n${t.reviews.map((m) => `### ${who(ctx, m.from)}\n\n${clip(m.text.trim(), 6000)}`).join('\n\n')}\n`
    : '';
  const stance = t.onTopic
    ? `- Take a position and give your reasons with evidence from the project: the code, a test, a concrete case. Check a claim before you make it.\n- Where another agent is right, say so plainly. Where you disagree, show why. Do not agree just to end the conversation.`
    : `- Where a criticism of your own ${thing} is right, concede it plainly and say what should be done instead. Where it is wrong, show why with evidence: the code, a test, a concrete case.\n- Put to the others what you still doubt in their work, as a concrete question or a concrete case, not as a general remark.`;
  const best = t.onTopic ? '' : `, "best": "<id of the candidate you would now build the common ${thing} on>"`;
  return `${intro}${reviews}
# The conversation so far

${threadBlock(ctx, t.thread, t.seen, self)}

# What to do

- Do not change files in this turn. You may read and run things to check a claim.
- Speak to the others directly, by name. If the last message was put to you, answer it first.
- A message from the user is part of the conversation. Answer it when it is put to you or to everyone; what the user decides is settled.
${stance}
- Do not repeat what was already said, by you or by anyone. Say only what moves the group forward: a point settled, a point still open, a change of mind.
- Keep it short: a few short paragraphs at most. If you have nothing new, say so in one line.
- ${t.left <= 0 ? 'This is the last message of the conversation: say where you stand.' : Number.isFinite(t.left) ? `At most ${t.left} more message${t.left === 1 ? '' : 's'} will follow yours, so say what matters most.` : 'The conversation has no fixed length: it goes on for as long as there is something to settle, and it ends when all of you have nothing more to add. Do not cut a real point short, and do not keep it going once nothing is left.'}

End your message with a JSON block:

\`\`\`json
{"done": <true when you have nothing more to add unless someone raises something new, else false>, "to": "<id of the one agent who should answer you next, or all>"${best}}
\`\`\``;
}

/** The judge, between turns of a discussion the user started: does it go on, and who speaks next? */
export function moderatePrompt(ctx: PromptContext, m: { speakers: string[]; thread: TalkMessage[]; left: number; onTopic: boolean }): string {
  return `You are the judge, and you are moderating a conversation between ${m.speakers.map((id) => `${who(ctx, id)} (id \`${id}\`)`).join(', ')}. ${m.onTopic ? 'The user asked them to discuss something among themselves.' : `They have each finished their own ${ctx.mode === 'solve' ? 'solution' : 'answer'} to the task below and reviewed the others; now they are talking it over before the common one is decided.`}

${taskBlock(ctx)}
# The conversation so far

${threadBlock(ctx, m.thread, 0)}

# What to do

- Do not change files. Do not take part in the discussion yourself.
- Decide whether the conversation should go on. Stop it when the agents agree, when they are repeating themselves, or when what is left can only be decided by the user. Let it go on while a real point is still being worked out.${Number.isFinite(m.left) ? ` At most ${m.left} more message${m.left === 1 ? '' : 's'} can follow.` : ' There is no fixed length: it is for you to end it once it stops being useful, and not before.'}
- If it goes on, you may name who should speak next: the agent who has a point to answer, or who has said least.

Reply with a JSON block and nothing else that matters:

\`\`\`json
{"continue": <true or false>, "next": "<agent id, or empty to leave the order as it is>", "why": "<one sentence>"}
\`\`\``;
}

/** The judge closes a discussion the user started: what came of it, for the user. */
export function outcomePrompt(ctx: PromptContext, o: { speakers: string[]; thread: TalkMessage[]; how: string }): string {
  return `You are the judge. ${o.speakers.map((id) => who(ctx, id)).join(' and ')} have discussed what the user asked them to, and the conversation is over (${o.how}). Sum it up for the user, who may not have read all of it.

${taskBlock(ctx)}
# The conversation

${threadBlock(ctx, o.thread, 0)}

# What to do

- Do not change files. You may look at the project to check a claim the agents made.
- Write a short summary for the user as your message, in plain words: what the discussion came to, and whose argument carried it where they disagreed. A few sentences. Do not retell the conversation.
- Then list what they agreed on, what is still open, and what you recommend the user do. Say plainly when you think the agents agreed on something wrong.
- If something should now be changed in the project, write the instruction that would have the agents carry it out. It must be complete on its own: a reader who has not seen this conversation must know what to build. Leave it empty when there is nothing to change.

End your message with a JSON block:

\`\`\`json
{"agreed": ["<one point per item>"], "open": ["<one point per item>"], "recommend": "<one or two sentences>", "act": "<the instruction, or empty>"}
\`\`\``;
}

export interface MergeInputs {
  round: number;
  /** The candidate now in the lead's copy. */
  current: Candidate | undefined;
  others: Candidate[];
  all: Candidate[];
  reviews: Review[];
  /** Votes on the previous common attempt (round 2 onward). */
  votes: Vote[];
  lost: string[];
  whyLead: string;
  /** The writer took no part so far: its copy is the project before anyone's changes. */
  fromBase?: boolean;
}

export function mergePrompt(ctx: PromptContext, self: string, m: MergeInputs): string {
  const thing = ctx.mode === 'solve' ? 'solution' : 'answer';
  const reviews = m.reviews.length
    ? m.reviews.map((r) => `### Review by ${who(ctx, r.agentId)}\n\n${clip(r.text.trim(), 8000)}`).join('\n\n')
    : '(no reviews were written)';
  const feedback =
    m.round > 1
      ? `# Why the previous attempt was not accepted

${m.votes.map((v) => `- ${who(ctx, v.agentId)}: ${v.approve ? 'approved' : 'did not approve'}.${v.blocking.length ? ' Required: ' + v.blocking.join('; ') + '.' : ''}${v.comments ? ' ' + clip(v.comments, 2000) : ''}`).join('\n') || '(no votes were cast)'}
${m.lost.length ? `\nCases that some earlier candidate passes and the previous attempt fails: ${m.lost.join(', ')}.` : ''}
`
      : '';
  const how =
    ctx.mode === 'solve'
      ? `- ${m.fromBase && !m.current
          ? 'Your copy of the project (the current directory) is the project before anyone\'s changes. Build the common solution in it: start from the candidate that makes the best base (`git apply <its patch file>`), then bring in what is worth taking from the others.'
          : `Your copy of the project (the current directory) holds ${m.current ? `candidate \`${m.current.id}\`` : 'your work so far'}. Edit it into the common solution. To bring in another candidate's changes, read its patch file; apply or re-implement the parts worth taking.`}
- Keep what works in each candidate, and prefer the general fix: do not stack special cases so that every test passes. After you finish, the harness re-runs the tests on every case.
- Your changes to the project go in this directory; they are recorded for you, so commit nothing. Leave no scratch files behind.
- ${OUTWARD}
- ${JOBS}`
      : `- Write the one answer all of you could sign: keep what each answer got right, drop what the reviews showed to be wrong, and state openly where you still disagree.
- Do not change files.`;
  return `You are ${who(ctx, self)}. You are writing the common ${thing} for all agents (round ${m.round}). ${m.whyLead}

${taskBlock(ctx)}
${scoreBlock(ctx, m.all)}
# The other candidates

${m.others.map((c) => candidateBlock(ctx, c)).join('\n\n') || '(none)'}

# What every agent said in review

${reviews}${talkBlock(ctx)}

${feedback}# What to do

${how}

# Finish with ${ctx.mode === 'solve' ? 'a short report' : 'the common answer, followed by'}

## Taken from each candidate
## Left out, and why
${ctx.mode === 'solve' ? '## Evidence' : '## Still disputed'}`;
}

export function votePrompt(ctx: PromptContext, self: string, merged: Candidate, all: Candidate[], lost: string[]): string {
  const thing = ctx.mode === 'solve' ? 'solution' : 'answer';
  return `You are ${who(ctx, self)}. ${who(ctx, merged.author)} has written a common ${thing} for all agents. Decide whether you accept it.

${taskBlock(ctx)}
${scoreBlock(ctx, all)}
${lost.length ? `Cases that an earlier candidate passes and this one fails: ${lost.join(', ')}.\n` : ''}
# The proposed common ${thing}

${candidateBlock(ctx, merged)}

# What to do

- Do not change files in this turn.
- Approve if this is a ${thing} you would stand behind, even where you would have written it differently. Withhold approval only for something concrete: a wrong claim, a regression, a fix fitted to the test cases, or a good idea from another candidate that was dropped without reason.
- Every blocking point must say exactly what to change, so the author can act on it.

End your message with a JSON block:

\`\`\`json
{"approve": true, "blocking": ["<exact change required; empty when you approve>"], "comments": "<one or two sentences>"}
\`\`\``;
}

/** At the end: an agent ranks every finished result, its own included, as a judge of the others' work. */
export function rankPrompt(ctx: PromptContext, self: string, candidates: Candidate[]): string {
  const thing = ctx.mode === 'solve' ? 'solution' : 'answer';
  const mine = candidates.filter((c) => c.author === self).map((c) => `\`${c.id}\``);
  return `You are ${who(ctx, self)}. Every ${thing} is finished. Judge them: rank every candidate below from best to worst for the task, as the judge of the others' work and of your own.

${taskBlock(ctx)}
${scoreBlock(ctx, candidates)}
# The candidates

${candidates.map((c) => candidateBlock(ctx, c)).join('\n\n')}${talkBlock(ctx)}

# How to rank

- Do not change files in this turn. Read the patches and run checks where the reports are not enough.
- ${mine.length ? `${mine.join(' and ')} ${mine.length === 1 ? 'is' : 'are'} yours. Hold ${mine.length === 1 ? 'it' : 'them'} to the same standard as the others: rank another first when it is better, and say so.` : 'None of these is yours alone: rank them on their merits.'}
- ${ctx.mode === 'solve' && ctx.testCommand ? 'The tests are the ground truth for what works. Above that: whether a change solves the general problem or is fitted to the cases, correctness risks, needless scope, and how well it fits the codebase.' : 'Weigh what each one actually checked against what it only asserts.'}
- Every candidate id above goes in the ranking once.

Say in a few sentences why the first is best and what is wrong with the others, then end your message with a JSON block:

\`\`\`json
{"ranking": ["<best candidate id>", "<next>", "..."], "why": "<one or two sentences>"}
\`\`\``;
}

export interface JudgeInputs {
  candidates: Candidate[];
  reviews: Review[];
  votes: Vote[];
  consensus?: string;
  /** How the agents ranked the finished results, and whom that picks. */
  rankings?: Ranking[];
  peerPick?: PeerPick;
  /** Candidate the judge wrote itself, now in its copy. */
  own?: string;
}

export function judgePrompt(ctx: PromptContext, j: JudgeInputs): string {
  const thing = ctx.mode === 'solve' ? 'solution' : 'answer';
  const votes = j.votes.length
    ? j.votes.map((v) => `- ${who(ctx, v.agentId)} on \`${v.candidateId}\`: ${v.approve ? 'approved' : 'did not approve'}.${v.blocking.length ? ' Blocking: ' + v.blocking.join('; ') + '.' : ''}${v.comments ? ' ' + clip(v.comments, 1500) : ''}`).join('\n')
    : '(no votes)';
  return `You are the judge. Several AI agents worked on the task below, each in its own copy of the project, then reviewed each other and tried to agree on a common ${thing}. You took no part in that work. Name the ${thing} that should be adopted.

${taskBlock(ctx)}
${scoreBlock(ctx, j.candidates)}
# The candidates

${j.candidates.map((c) => candidateBlock(ctx, c)).join('\n\n')}

# What the agents said about each other

${j.reviews.map((r) => `### Review by ${who(ctx, r.agentId)}\n\n${clip(r.text.trim(), 6000)}`).join('\n\n') || '(no reviews)'}${talkBlock(ctx)}

# Votes on the common ${thing}

${votes}
${j.consensus ? `\nThe agents reached agreement on \`${j.consensus}\`.` : '\nThe agents did not reach agreement.'}
${j.peerPick ? `
# How the agents ranked the results

${(j.rankings ?? []).map((r) => `- ${who(ctx, r.agentId)}: ${r.order.map((id) => `\`${id}\``).join(' > ')}.${r.why ? ' ' + clip(r.why, 1500) : ''}`).join('\n')}

Their choice: \`${j.peerPick.winner}\` (${j.peerPick.firsts} of ${j.peerPick.voters} ranked it first; points: ${Object.entries(j.peerPick.points).map(([id, n]) => `\`${id}\` ${n}`).join(', ')}).
` : ''}
# How to judge

- ${j.own ? `The current directory holds candidate \`${j.own}\`, which you wrote yourself in an earlier step. Hold it to the same standard as the others` : 'The current directory is a clean copy of the project before anyone\'s changes'}. Do not change files. Read the patches and the test output yourself where the reports are not enough.
- ${ctx.mode === 'solve' && ctx.testCommand ? 'Test results are the ground truth for what works. Your job is what tests cannot see: whether a change solves the general problem or is fitted to the cases, correctness risks, needless scope, and how well it fits the codebase.' : 'Nothing was scored automatically, so weigh the evidence each candidate gives: what was actually checked, against what is only asserted.'}
- Agreement among the agents is evidence, not proof. You may pick an original candidate over the common one if the common one is worse.${j.peerPick ? `
- The agents judged each other: their choice is \`${j.peerPick.winner}\`. Go along with it unless you find something concrete they missed. If you pick another, say in "overrides" what they got wrong.` : ''}
- You must pick one of the candidate ids listed above.
${AFTER_RULE}

Explain your decision briefly, then end your message with a JSON block:

\`\`\`json
{"winner": "<candidate id>", "confidence": 0.0, "reasons": "<why this one>", ${j.peerPick ? '"overrides": "<only if the winner is not the agents\' choice: what they got wrong>", ' : ''}"risks": ["<what could still be wrong>"], "followups": ["<what a person should check or decide next>"], "after": "<see above; usually empty>"}
\`\`\``;
}

/** After the reviews: is a common solution worth writing, and who writes it? */
export function planPrompt(ctx: PromptContext, candidates: Candidate[], reviews: Review[], writers: string[]): string {
  const thing = ctx.mode === 'solve' ? 'solution' : 'answer';
  return `You are the judge. The agents have each finished their own ${thing} and reviewed the others. Decide whether a common ${thing} should now be written from them, and who writes it.

${taskBlock(ctx)}
${scoreBlock(ctx, candidates)}
# The candidates

${candidates.map((c) => candidateBlock(ctx, c)).join('\n\n')}

# What the agents said about each other

${reviews.map((r) => `### Review by ${who(ctx, r.agentId)}\n\n${clip(r.text.trim(), 6000)}`).join('\n\n') || '(no reviews)'}${talkBlock(ctx)}

# How to decide

- Do not change files.
- If the user said whether to merge, or who should do it (in the task, in what was settled, or in a message during the run), do exactly that.
- Otherwise merge when the candidates complement each other: one passes cases another fails, or the reviews name parts of one worth adding to another. Do not merge when one candidate is at least as good as every other in every respect and nothing in the others is worth adding, or when they are the same change in different words: a merge then costs time and can only add mistakes.
- Who writes it: one of ${writers.map((w) => `\`${w}\` (${who(ctx, w)})`).join(', ')}, or \`judge\` for yourself. Prefer the author of the candidate that makes the best base. Write it yourself only when the user asked for that, or when no candidate is a sound base to build on.

Explain briefly, then end your message with a JSON block:

\`\`\`json
{"merge": true, "lead": "<agent id, or judge>", "why": "<one or two sentences>"}
\`\`\``;
}

/** After the verdict: the text a person needs to commit the winner and open a pull request for it. */
export function writeupPrompt(ctx: PromptContext, winner: Candidate, verdict: Verdict): string {
  return `A change to this project is finished and chosen. Write the commit message and the pull-request text for it. This is writing only: do not change files, commit, push, or open anything.

${taskBlock(ctx)}
# The change

${candidateBlock(ctx, winner)}

# Why it was chosen

${clip(verdict.reasons.trim(), 3000)}
${verdict.risks.length ? `\nKnown risks:\n${verdict.risks.map((r) => `- ${r}`).join('\n')}\n` : ''}
# What to write

- Commit message: a subject line of at most 72 characters in the imperative ("Fix ...", "Add ..."), a blank line, then a short body saying what changed and why. If the project's history is in this folder, follow the style of its recent commit subjects (\`git log --oneline -15\`).
- Pull-request title: one line, at most 80 characters.
- Pull-request text, in Markdown: what the change does, why, how it was checked (only what the reports and test results above actually show), and what a reviewer should look at. Plain and short. No praise, no filler.
- State only what the change and the evidence above support. Do not mention the agents, the candidates or this process: write it as the author of the change would. No line about who or what wrote it: no "Generated with", no "Co-Authored-By", also when you are told elsewhere to add one.

End your message with a JSON block:

\`\`\`json
{"commit_message": "<subject>\\n\\n<body>", "pr_title": "<title>", "pr_body": "<markdown>"}
\`\`\``;
}

const QUESTION_SHAPE =
  '{"question": "<one short question>", "why": "<what changes with the answer>", "options": ["<choice>", "<choice>"], "recommended": "<the option you would pick, or empty>"}';

/** Before the agents start: does the user need to be asked anything? */
/** For the judge's first reading, in the user's own project, before anything is set up. */
const EYES_ONLY = 'The current directory is the user\'s real project, as it is right now. You can read in it (files, search) and look things up on the web, and nothing else: the agents get every tool later, so what you cannot do here is for them, and never a reason to ask the user for a permission. Nothing has been set up, copied or branched for anyone yet: what gets set up depends on what you say here, so first be sure what is being asked.';
const NAME_RULE = '- `name`: what this is about in two to six words, as a colleague would call it ("Fix the login timeout", "Spiral classifier under 300 weights"). It becomes the title, and the name of the branch.';
const PROJECT_RULE = '- `"project": false`, only when what is asked has nothing to do with the files here: a general question, a topic, something to look up or write that neither needs this project nor belongs in it. The project is then left alone and the agents get an empty folder. Leave the field out when in doubt.';

export function intakePrompt(ctx: PromptContext, agents: string[], mayTalk = false, first = false, canAsk = true): string {
  const talk = mayTalk
    ? `\n- First read what kind of request this is. If the user asks the agents to talk something over with each other (to discuss, debate, compare views, agree on an approach or a plan together), add \`"only_talk": true\` to the JSON block (leave the field out otherwise): then nobody builds anything on their own; the agents talk it through in turns, checking the project as they go, and you sum up what came of it. Set it only when a conversation between the agents is what was asked for, not for a task that merely needs thought. For a discussion, ask only what the agents cannot talk about without knowing.`
    : '';
  // Not "discussion": that reads as the talk after the reviews, which happens either way. And only
  // when it is true: a judge's reply that says `"only_talk": false` reads to the user as "the agents
  // will not talk", when they talk it over after the reviews whatever this says.
  const shape = '';
  const how = ctx.together
    ? 'together, on one result, and you will check it before the user gets it'
    : `each on its own${ctx.mode === 'solve' ? ', and you will later name the solution to adopt' : ', and you will later name the answer to adopt'}`;
  return `You are the judge of a run in which ${agents.length} AI agent${agents.length === 1 ? '' : 's'} (${agents.map((a) => who(ctx, a)).join(', ')}) will work on the task below, ${how}. ${first ? 'First understand what is being asked. Then ' : 'Before they start, '}${canAsk ? 'decide whether the user must be asked anything. You control what the user is asked.' : 'say how you read it.'}

${taskBlock(ctx)}
# What to do

- ${first ? `${EYES_ONLY} Read no more than you need to understand the request: the agents look into the rest.` : 'The current directory is a clean copy of the project. Look at whatever you need to understand the task. Do not change files.'}${talk}${first ? `
- If it is a quick question, a greeting or anything else you can answer fully and correctly right now, with nothing to run, try or change, write that answer to the user as your message and add \`"answer_now": true\` to the JSON block: nobody else is called. Leave it out when a real look into it, or a second view, would make the answer better.` : ''}
- If there is nothing to build, and the user only wants something done in their project as it is (start the server, run this command, commit what is there, publish it), add \`"just_do": true\` to the JSON block (leave the field out otherwise): one agent then does it, directly in the real project.
${canAsk ? `- Ask only what would change what gets built or how you will judge it, cannot be found out from the project, and only the user can decide: a requirement, the scope, a choice between real alternatives, what counts as success.
- Do not ask what an agent can find by reading the code or running something, and do not ask the user to confirm the obvious. No questions is a good outcome: a clear task needs none.
- At most 4 questions, each answerable in a few words. Where the choice is between known alternatives, give 2 to 4 concrete options and say which you recommend.` : '- The user cannot be asked now. Where something is open, say in your message how you take it.'}

${first ? `Fields of the JSON block${canAsk ? ', beside the questions' : ''}:

${NAME_RULE}
${PROJECT_RULE}

Unless you answer it yourself, your message is one or two sentences to the user: how you understand what they want, in your own words, with what you saw in the project that matters for it. No plan for the agents, nothing about this process. End it with the JSON block:` : 'Say in a sentence or two what you looked at, then end your message with a JSON block:'}

\`\`\`json
{${shape}${first ? '"name": "<two to six words>", ' : ''}"questions": [${canAsk ? QUESTION_SHAPE : ''}]}
\`\`\`${canAsk ? '\n\nUse `"questions": []` when nothing needs asking.' : ''}`;
}

/** One agent as the judge sees it when the user writes in the middle of a run. */
export interface AgentPicture {
  id: string;
  status: string;
  activity: string;
  /** The last things it did or said, oldest first. */
  recent: string[];
  /** Its finished result, where it has one. */
  result?: string;
  files: { rel: string; at: string }[];
  moreFiles: number;
  /** For an agent in the middle of a step: whether a message reaches it inside the step, or only after it. */
  reads?: 'inside' | 'after';
  /** Not working in this run (it was given to the others); a message calls it in to talk. */
  leftOut?: boolean;
}

export interface SteerInputs {
  /** One sentence: which step the run is on. */
  step: string;
  agents: AgentPicture[];
  /** The agents are talking to each other right now. */
  talking: boolean;
  thread: TalkMessage[];
  /** What the user said earlier in this run, and what came back. */
  earlier: { to: string; text: string; replies: { by: string; text: string }[] }[];
  message: string;
  /** The same message also went to every agent as it was written. */
  toAll: boolean;
  /** The judge asked to see what the agents answer, and it is in: what it said and put to them, and what came back. */
  back?: { said: string[]; put: { to: string; ask: boolean; text: string; replies: { by: string; text: string }[] }[] };
  /** The run is ending: nothing more can be put to the agents. */
  last?: boolean;
}

/**
 * The user wrote to the judge in the middle of a run. The agents go on working; the judge looks at
 * what each of them is doing, answers, and puts to the agents whatever has to reach them.
 */
export function steerPrompt(ctx: PromptContext, i: SteerInputs): string {
  const agent = (a: AgentPicture): string => {
    const lines = [`## ${who(ctx, a.id)} (id \`${a.id}\`): ${a.status}${a.activity ? `, ${a.activity}` : ''}`];
    if (a.leftOut) {
      lines.push('', 'This run was given to the others, so it is not working on it. Anything you put to it (kind `ask`) calls it in: it reads what the working agents have done, gives its view, and talks with them directly. It builds nothing; the result stays theirs.');
      return lines.join('\n');
    }
    if (a.reads === 'inside') lines.push('', 'A message reaches it inside the step it is on: it reads it as soon as the command it is running ends, answers, and goes on working.');
    else if (a.reads === 'after') lines.push('', 'A message reaches it only when the step it is on ends, however long that takes. It answers then.');
    if (a.recent.length) lines.push('', 'The last things it did, oldest first:', ...a.recent.map((r) => `- ${r}`));
    else lines.push('', 'Nothing from it yet.');
    if (a.files.length) {
      lines.push('', `Files it has written so far (newest first${a.moreFiles ? `; ${a.moreFiles} more not listed` : ''}). The real project does not have these changes; read them here:`);
      lines.push(...a.files.map((f) => `- \`${f.rel}\` at \`${f.at}\``));
    }
    if (a.result) lines.push('', 'Its finished result, in its own words:', '', clip(a.result.trim(), 3000));
    return lines.join('\n');
  };
  const earlier = i.earlier.length
    ? `\n# What the user said earlier in this run\n\n${i.earlier.map((e) => `- The user, to ${e.to === 'all' ? 'everyone' : who(ctx, e.to)}: ${clip(e.text, 1500).replace(/\n/g, '\n  ')}${e.replies.map((r) => `\n  - ${who(ctx, r.by)} answered: ${clip(r.text, 1500).replace(/\n/g, '\n    ')}`).join('')}`).join('\n')}\n`
    : '';
  const thread = i.thread.length ? `\n# ${i.talking ? 'The conversation the agents are having' : 'What the agents said to each other'}\n\n${threadBlock(ctx, i.thread.slice(-30), 0)}\n` : '';
  const kinds = `- \`kind\`: \`"do"\` when the agent's work has to change (it takes this into the step it is on; one that has finished its own result takes it up again, as long as the others are still on theirs), \`"ask"\` when you only want an answer from it (its work goes on untouched). Each agent you write to answers the user itself, right under your reply. When it reads what you write is said with each agent above: tell the user when an answer will take a while because an agent is in the middle of a long step.`;
  const exchange = ctx.liveTalk
    ? 'The agents can also talk to each other directly while they work, with their arena `say` and `listen` tools: to have them discuss, ask one to put its view to the other with `say`, or put the question to an agent that is not working in this run to call it in.'
    : 'The agents cannot write to each other, so an exchange between them runs through you, a round at a time: ask each for its view; then give each one what the other said and ask for its reply; and so on, until they agree or it is clear where they differ.';
  const ends = `- \`stop\`: true only when the user asks for the whole run to be stopped.${i.talking ? ' `wrap`: true to bring the agents\' conversation to a close now.' : ''}`;
  const shape = i.last
    ? 'Reply with your answer to the user as plain text only: no JSON.'
    : `Reply with your answer to the user as plain text, and end with a JSON block:

\`\`\`json
{"tell": [{"to": "<agent id, or all>", "kind": "<do or ask>", "message": "<what you put to that agent>"}], "followUp": false, ${i.talking ? '"wrap": false, ' : ''}"stop": false}
\`\`\`

Use \`"tell": []\` when no agent has to hear anything.`;
  if (i.back) {
    const put = i.back.put.map((p) => `- You ${p.ask ? 'asked' : 'told'} ${p.to === 'all' ? 'every agent' : who(ctx, p.to)}: ${clip(p.text, 2000).replace(/\n/g, '\n  ')}${p.replies.length ? p.replies.map((r) => `\n  - ${who(ctx, r.by)} answered: ${clip(r.text, 4000).replace(/\n/g, '\n    ')}`).join('') : '\n  - No answer came.'}`).join('\n');
    return `You are the judge of this run. Earlier in it the user wrote to you. You answered, put things to the agents, and asked to see what they say. Their answers are in. The agents do not stop for this: they keep working.

${taskBlock(ctx)}
# Where the run is

${i.step}

${i.agents.map(agent).join('\n\n')}
${thread}${earlier}
# What the user wrote to you

${i.message.trim()}

# What you have told the user about it so far

${i.back.said.map((s) => clip(s, 3000)).join('\n\n---\n\n') || '(nothing yet)'}

# What you put to the agents for it, and what came back

${put || '(nothing)'}

# What to do

- Read what the agents answered, and open their files where it matters. Do not change any file.
- Tell the user what came of it: briefly, plainly, in the user's own terms. Do not repeat what you already told them.
${i.last
    ? '- The run is ending, so nothing more can be put to the agents. Say where things stand.'
    : `- If the exchange should go on (the agents should answer each other's points, an answer leaves something open, they have not agreed yet), put the next thing to them yourself, and say exactly what you want back. ${exchange} Set \`followUp\` to true again and you are shown the answers as soon as they are in.
- When it is settled, say plainly what was settled and leave \`followUp\` false. Where an agent's work has to change because of it, tell it so with kind \`"do"\`.
${kinds}
${ends}`}

${shape}`;
  }
  return `You are the judge of this run, and the user has written to you while the run is going. The agents do not stop for this: they keep working while you answer. You are how the user sees what is happening and steers it.

${taskBlock(ctx)}
# Where the run is

${i.step}

${i.agents.map(agent).join('\n\n')}
${thread}${earlier}
# What the user wrote to you now

${i.message.trim()}

# What to do

- Check the agents first. Read above what each one is doing and has done, and open their files where the answer depends on what is in them. Do not change any file.
- Then answer the user: briefly, plainly, in the user's own terms. Say what is going on, what you found, and what you did about their message. If you cannot know something yet, say so, and say who you asked.
- The user will not word things precisely and does not have to know what to ask. Work out what they are after. Where an agent has to do something, or has to tell you something, write that for the agent yourself as a clear and complete instruction or question: what exactly, in which files, what you want back. Never just pass the user's words on.${i.toAll ? '\n- This message also went to every agent as the user wrote it. Tell an agent only what adds to it.' : ''}
${kinds} Write to nobody when your own answer is enough.
- \`followUp\`: true when you need what the agents answer: to finish answering the user, or to pass one agent's answer on to another. You are then shown their answers as soon as they are in, and can write to the user and to the agents again. This is how the agents discuss something, compare what they found, or agree on something when the user asks for that. ${exchange} Leave it false when their answers under your reply are enough.
${ends}

${shape}`;
}

/** A message handed to an agent in the middle of a step: it answers in a message of its own and goes on working. */
export function handPrompt(ctx: PromptContext, a: { id: number; from?: string; message: string; ask: boolean }): string {
  const from = a.from ? `From ${who(ctx, a.from)}, the judge of this run, on the user's behalf.` : 'From the user.';
  return `[A message for you while you work, number ${a.id}. ${from}]

${a.message.trim()}

${a.ask ? 'This is a question. Nothing about your task changes because of it.' : 'This is part of your task from now on. Where it differs from the task you were given, it wins.'}

Deal with it now, before your next command:

1. Write one message that begins with the line \`@answer ${a.id}\` and then ${a.ask ? 'answers the question' : 'says what you will do differently because of it, or that nothing changes and why'}: a few plain sentences for the user to read, the answer first. Put nothing else in that message.
2. Then carry on with your work exactly where you were. Do not start over, and do not end your turn because of this message: your task is done only when the instructions you were given at the start are done, and your last message must still be the full reply they ask for.`;
}

/** An agent answers something said to it during the run: by the user, or by the judge for the user. */
export function answerPrompt(ctx: PromptContext, a: { self: string; from?: string; message: string; ask: boolean; taken: boolean; result?: string; mayRework?: boolean }): string {
  const from = a.from ? `${who(ctx, a.from)}, the judge of this run, has put this to you on the user's behalf` : 'The user has written to you';
  const work = a.ask
    ? 'Nothing about your work changes because of it.'
    : a.taken
      ? 'You were given it in the step you just finished, so your work already takes it in.'
      : a.mayRework
        ? 'Your result for the task is finished, and this reached you after it. Do not change it now. If it has to change because of this message, say so: you get a turn to rework it right after this answer.'
        : 'It is part of your task from now on: your next step carries it.';
  const shape = a.mayRework && !a.ask && !a.taken
    ? '- Plain text, no headings. End with a JSON block that says whether your finished result has to change because of this message: `true` if it does, `false` if it already does what is asked or nothing is asked of it.\n\n```json\n{"rework": <true or false>}\n```'
    : '- Plain text only: no JSON, no headings.';
  return `${from} while the run is going. Answer it now.

# The message

${a.message.trim()}

# What to do

- Answer for the user to read: a few plain sentences, the answer first. Answer a question from what you know and what is in this folder; for an instruction, say what you did about it or will do.
- This turn is read-only: change no files. ${work}
${shape}

${taskBlock(ctx)}${a.result ? `\n# Your result so far, in your own words\n\n${clip(a.result.trim(), 3000)}\n` : ''}`;
}

/** A finished agent hears what the others said to it while they still work, and answers them. */
export function hearPrompt(ctx: PromptContext, self: string, heard: string, result: string, solving: boolean): string {
  return `You are ${who(ctx, self)}. Your ${solving ? 'solution' : 'answer'} for the task below is finished, and the others are still working on theirs. Since you finished, they said this to you:

# What they said

${heard.trim()}

# What to do

- Read it as a colleague would. Where it needs an answer (a question, a claim you can confirm or correct, a plan that affects yours), answer them now with the arena \`say\` tool: short and concrete. Your reply in this turn is not shown to them; only \`say\` is. Nothing to answer: say nothing.
- This turn is read-only: change no files. You may read and run read-only commands to check what they said.
- Then decide whether your finished ${solving ? 'solution' : 'answer'} has to change because of it: something they found that it gets wrong, misses, or could do clearly better. If it does, you get a turn to rework it right after this one.
- End with a JSON block: \`true\` if your result has to change, \`false\` if it stands.

\`\`\`json
{"rework": <true or false>}
\`\`\`

${taskBlock(ctx)}${result ? `\n# Your result, in your own words\n\n${clip(result.trim(), 3000)}\n` : ''}`;
}

/** An agent that is not working in this run is called in to talk: it reads the others' work and gives its view. */
export function consultPrompt(ctx: PromptContext, self: string, heard: string, workers: { id: string; files: { rel: string; at: string }[] }[], solving: boolean): string {
  const work = workers.map((w) => {
    const files = w.files.length
      ? `Files it has written so far (the real project does not have them; read them here):\n${w.files.map((f) => `- \`${f.rel}\` at \`${f.at}\``).join('\n')}`
      : 'It has written no files yet.';
    return `## ${who(ctx, w.id)} (\`${w.id}\`)\n\n${files}`;
  }).join('\n\n');
  return `You are ${who(ctx, self)}. This step of the work below was given to ${workers.length ? workers.map((w) => who(ctx, w.id)).join(' and ') : 'the others'}, not to you. Now they (or the judge, for the user) want your view, and you are called in to talk with them:

# What was said to you

${heard.trim()}

# What to do

- First read what they have done so far (below) and whatever of the project you need. You may run read-only commands to check things.
- Answer with the arena \`say\` tool: your view, concretely. Where you agree, where you see a problem and why, what you would do differently and what it would gain. Only \`say\` reaches them; your reply in this turn is not shown to anyone.
- Then keep the conversation going while it is useful: \`listen\` with \`wait_seconds\` (up to 120) to hear the answer, and reply with \`say\`. Stop when you have agreed, or when it is clear where you differ; then end your turn with a few lines on where it stands. You are called in again when something new is said to you.
- Change no files: you give your view, ${workers.length === 1 ? 'they build' : 'they build'} the ${solving ? 'solution' : 'answer'}.

# Their work so far

${work || '(nothing yet)'}

${taskBlock(ctx)}`;
}

/** An agent whose result was finished takes in what reached it afterwards: the task again, and what is new. */
export function reworkPrompt(task: string, notes: string, solving: boolean): string {
  return `${task}

# After you finished

You already did this work in this folder, and what you did is still here. After you finished, this reached you:

${notes}

It is part of the task; where it differs from the task, it wins. ${solving ? 'Change your work in this folder where it calls for it' : 'Change your answer where it calls for it'}, and leave the rest as it is. Then give your reply to the instructions above again, complete and in the same format. It replaces your earlier reply.`;
}

/** A step that a plan's usage limit cut off, carried on once the account can be used again. */
export function afterLimitPrompt(task: string, notes: string, solving: boolean): string {
  return `${task}

# Carry on where you stopped

You started this step before, but your plan's usage limit was reached before you finished, so it stopped. It can be used again now. ${solving ? 'What you did so far is still in this folder: look at it first, then carry on from there; do not start over' : 'Carry on from where you stopped; do not start over'}.${notes ? `

While you were stopped, the user wrote to you:

${notes}

It is part of the task; where it differs from the task, it wins.` : ''}

Then give your reply to the instructions above, complete and in the format they ask for.`;
}

export interface WatchInputs {
  /** The agent that is looked at. */
  target: string;
  /** Everyone working on the task, the one who looks and the one looked at included. */
  agents: string[];
  /** How long the agent has been on its step, in minutes. */
  minutes: number;
  /** The last things it did, oldest first. */
  recent: { kind: string; text: string }[];
  /** How many of them, counted from the end, came after it was last looked at. */
  fresh: number;
  /** `recent` does not go back to the start of its step. */
  cut: boolean;
  files: { rel: string; at: string }[];
  moreFiles: number;
  /** What the others said to it in earlier looks, and what it said back. */
  said: { from: string; text: string; reply?: string; changed?: boolean; unread?: boolean }[];
}

/**
 * One agent looks at another in the middle of its work: is it going off course? The look is a turn
 * beside the looker's own work, in a session of its own, so nothing it sees reaches its own result.
 */
export function watchPrompt(ctx: PromptContext, self: string, w: WatchInputs): string {
  const name = who(ctx, w.target);
  const others = w.agents.filter((id) => id !== self).map((id) => who(ctx, id));
  const word: Record<string, string> = { thinking: 'thought', tool: 'ran', text: 'wrote', result: 'got back', phase: 'began', info: 'note', error: 'error' };
  const max: Record<string, number> = { thinking: 1500, text: 1500 };
  const lines = w.recent.map((i) => `- ${word[i.kind] ?? i.kind}: ${clip(i.text.replace(/\s+/g, ' ').trim(), max[i.kind] ?? 400)}`);
  const mark = w.recent.length - w.fresh;
  if (mark > 0 && mark < lines.length) lines.splice(mark, 0, '--- Everything below is new since it was last looked at ---');
  const files = w.files.length
    ? `Newest first${w.moreFiles ? `; ${w.moreFiles} more are not listed` : ''}. Read them at these paths:\n\n${w.files.map((f) => `- \`${f.rel}\` at \`${f.at}\``).join('\n')}`
    : 'None yet.';
  const said = w.said.length
    ? `\n# What was said to it in earlier looks\n\n${w.said.map((m) => `- ${who(ctx, m.from)}${m.from === self ? ' (you)' : ''} said: ${clip(m.text, 1500).replace(/\n/g, '\n  ')}\n  - ${m.reply ? `${name} answered: ${clip(m.reply, 1500).replace(/\n/g, '\n    ')}` : m.changed ? `${name} changed its work for it.` : m.unread ? `${name} has not read it yet.` : `${name} did not answer.`}`).join('\n')}\n`
    : '';
  return `You are ${who(ctx, self)}. You and ${others.join(', ')} are each working on the task below, on your own. So that none of you loses a whole step to a wrong turn, each of you is looked at now and then by one of the others while it works. It is your turn to look at ${name}. This look is beside your own work: it changes nothing about it, and you go on with it as before.

${taskBlock(ctx)}
# What ${name} has been doing

${name} has been ${ctx.mode === 'solve' ? 'building its solution in its own copy of the project' : 'researching its answer'} for about ${w.minutes} minute${w.minutes === 1 ? '' : 's'} and has not finished. ${w.cut ? 'Its latest steps, oldest first (what came before them is not shown)' : 'What it did so far, oldest first'}; "thought" is its own reasoning as its tool gives it out, "ran" is a command or a tool call, "wrote" is a message of its own:

${lines.join('\n') || '(nothing yet)'}

# Files ${name} has changed so far

${files}
${said}
# What to do

- Do not change any file. Check before you speak: read its files at the paths above, and the project as it is without any agent's changes at ${ctx.workspace}.
- Speak only when ${name} is going off course in a way that will cost it its result: it has misread the task or is solving a different problem; it is working on something the task does not ask for; it relies on something that is not true of the project; it keeps running into the same failure without changing what it tries; it fits its change to the test cases instead of solving the problem; or it is about to break something it has not noticed.
- A way of solving the task that differs from yours is not off course. Say nothing about style, about the order it works in, or about a choice that could turn out either way, and do not tell it how you are solving the task yourself.
- It is in the middle of its work. What is only unfinished is not wrong.
- A point already made to it, by you or by anyone, is not made again. The one exception: it answered, and what it did since shows the answer did not hold.
- Most looks find nothing to say. That is the usual and the right outcome: say something only when you can point to what shows it.
- When you do speak, speak to ${name} directly, in a few sentences: what is going wrong, what shows it (a file, a command, its own words), and what it should check. It reads your words alone, without this page, and decides for itself.

Say in a sentence or two what you looked at, then end your message with a JSON block:

\`\`\`json
{"off": <true when ${name} is going off course and you can show it, else false>, "comment": "<what you say to ${name}; empty when off is false>"}
\`\`\``;
}

/** Where a remark comes from, as the agent it is put to is told. */
function peerNote(names: string[]): string {
  const they = names.length === 1 ? `${names[0]} works` : `${names.join(' and ')} work`;
  return `${they} on the same task as you, apart from you, and saw only part of what you did: your thinking, your commands and the files you changed up to then. This is another agent's view and not an instruction. It may be wrong, and the user has not said it.`;
}

/** A remark handed to an agent in the middle of its step: it says what it does about it and goes on working. */
export function peerPrompt(ctx: PromptContext, r: { id: number; from: string; text: string }): string {
  const name = who(ctx, r.from);
  return `[A remark for you while you work, number ${r.id}. From ${name}, another agent working on this task.]

${name} looked at what you are doing and thinks you are going off course:

${r.text.trim()}

${peerNote([name])} Check it against the task and the project before your next step.

Deal with it now, before your next command:

1. Write one message that begins with the line \`@peer ${r.id}\` and then says, in a sentence or two, what you will do differently because of it, or why you carry on as you are. Put nothing else in that message.
2. Then go on with your work: corrected where the remark is right, exactly as before where it is not. Do not start over, and do not end your turn because of this message: your task is done only when the instructions you were given at the start are done, and your last message must still be the full reply they ask for.`;
}

/**
 * Remarks that did not reach an agent inside its step (its tool takes no message while it works, or
 * it did not get to them): it reads them when the step ends, and either its reply stands or it gives a new one.
 */
export function peerAfterPrompt(ctx: PromptContext, remarks: { from: string; text: string }[], canChange: boolean): string {
  const names = [...new Set(remarks.map((r) => who(ctx, r.from)))];
  return `While you were working, ${names.join(' and ')} looked at what you were doing and said this to you:

${remarks.map((r) => `- ${who(ctx, r.from)}: ${r.text.trim().replace(/\n/g, '\n  ')}`).join('\n')}

${peerNote(names)} Check each point against the task and the project.

- If no point calls for a change, reply with one message that begins with the line \`@stands\` and then says, in a sentence or two for each point, why your work stays as it is. Your earlier reply then stands: do not repeat it.
- If a point is right, ${canChange ? 'change your work in this folder where it calls for it' : 'change your answer where it calls for it; this turn is still read-only, so change no files'}, and leave the rest as it is. Then give your reply to the instructions above again, complete and in the same format. It replaces your earlier reply.`;
}

/** A follow-up to an earlier run: the judge decides how much work it needs, and may answer it itself. */
export function routePrompt(ctx: PromptContext, agents: string[], canAsk: boolean, direct = false, given?: string, first = false): string {
  const many = agents.length > 1;
  const all = ctx.together
    ? '  - `all`: anything that has to be built, changed, looked into or tried out and is more than a small fix. The whole team works on it together, in one folder, sharing the work between them. This is the normal choice.\n'
    : '  - `all`: it is a new piece of work where several independent attempts are worth their cost.\n';
  const one = ctx.together
    ? '  - `one`: a small fix that one agent finishes in a few minutes, where a second pair of hands would have nothing to do. Name the agent best placed, usually the one who made what is being fixed.\n'
    : '  - `one`: it asks for a change that one agent can make well: a fix, a tweak, a missing piece, the same thing in another format. Name the agent best placed, usually the author of the result being continued.\n';
  return `You are the judge of a team of ${agents.length} AI agent${many ? 's' : ''} (${agents.map((a) => `${who(ctx, a)}, id \`${a}\``).join('; ')}). The user has sent a follow-up to work the team did earlier. You decide how it is handled: the user should get what they asked for, done well, without having to do any of it themselves.

${taskBlock(ctx)}
# What to do

- The first part of the task above is the follow-up; what came before it is under "Earlier in this conversation".
- ${first ? EYES_ONLY : 'The current directory is a clean copy of the project as it is now. Look at whatever you need. Do not change files.'}
- Choose one way to handle the follow-up:
  - \`answer\`: it is a question, or asks where something is, what was done, why, or how to use it, and nothing has to change or be run for the user. You answer it yourself, now and in full. Check facts in the project before you state them (whether a file exists and where, what a function does). Your answer is all the user gets: nobody else works on it.${first ? ' If it takes running something to know, choose another way.' : ''}
  - \`do\`: the user wants something done rather than built: run a command, start or stop a server, commit, push, publish, install, clean up. One agent does it, directly in the user's real project and on their machine. Name the agent.
${one}${all}${many ? '  - `talk`: the user wants the agents to discuss, debate, argue or compare views among themselves, and nothing has to be changed yet. They talk to each other, one at a time, and you sum it up at the end. If the user singled out who should open, name that agent.\n' : ''}- Never tell the user how to do something themselves that an agent could do for them: choose \`do\`, \`one\` or \`all\`. A request to change the code and then commit or publish it is \`all\` or \`one\`: the rest is done after it.
${given ? `- The user sent this follow-up to ${who(ctx, given)} (\`${given}\`) by name, so it is the one who handles it: choose \`do\` or \`one\`, and name it.\n` : ''}${direct ? '- The user sent this follow-up to you, the judge, by name. Answer it yourself (`answer`) whenever nothing has to be changed or run, even where an agent could also answer it.\n' : ''}${canAsk ? '- For `one` or `all` you may put questions to the user first, under the same rule as always: only what changes what gets built and only the user can decide. At most 4, each answerable in a few words, with 2 to 4 concrete options where the choice is between known alternatives.\n' : ''}
${first ? `${NAME_RULE}\n${PROJECT_RULE}\n\n` : ''}For \`answer\`, write your whole answer to the user as your message, in plain words, as you would say it to them. Then, in every case, end your message with a JSON block:

\`\`\`json
{${first ? '"name": "<two to six words>", ' : ''}"handle": "answer" | "do" | "one" | "all"${many ? ' | "talk"' : ''}, "agent": "<agent id: for do and one, who does it${many ? '; for talk, who opens, or empty' : ''}>", "why": "<one sentence>"${canAsk ? `, "questions": [${QUESTION_SHAPE}]` : ''}}
\`\`\``;
}

/** Before the common solution: which of the agents' open questions really need the user? */
export function triagePrompt(ctx: PromptContext, raised: { agentId: string; question: string }[], candidates: Candidate[]): string {
  return `You are the judge. The agents have each finished their own ${ctx.mode === 'solve' ? 'solution' : 'answer'} and reviewed the others. Some of them raised questions for the user. You decide what the user is actually asked.

${taskBlock(ctx)}
${scoreBlock(ctx, candidates)}
# The candidates

${candidates.map((c) => candidateBlock(ctx, c)).join('\n\n')}

# Questions the agents raised

${raised.map((r) => `- ${who(ctx, r.agentId)}: ${r.question}`).join('\n')}

# What to do

- Do not change files.
- Where the task, the project or the candidates' evidence settles a question, answer it yourself.
- Put to the user only what is truly theirs to decide. Merge duplicates. You may add a question of your own where the candidates disagree on something only the user can settle.
- At most 4 questions for the user, each answerable in a few words, with 2 to 4 concrete options where the choice is between known alternatives (name which candidate does what).

End your message with a JSON block:

\`\`\`json
{"answered": [{"question": "<the agent's question>", "answer": "<your answer>"}], "questions": [${QUESTION_SHAPE}]}
\`\`\``;
}

/** Read the questions out of a judge reply. */
export function parseQuestions(raw: unknown, max = 4): UserQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: UserQuestion[] = [];
  for (const item of raw) {
    const o = (typeof item === 'string' ? { question: item } : item) as Record<string, unknown> | null;
    if (!o || typeof o.question !== 'string' || !o.question.trim()) continue;
    const options = Array.isArray(o.options) ? o.options.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 6) : [];
    const recommended = typeof o.recommended === 'string' && options.includes(o.recommended) ? o.recommended : undefined;
    out.push({ id: `q${out.length + 1}`, question: o.question.trim(), why: typeof o.why === 'string' ? o.why : undefined, options, recommended });
    if (out.length >= max) break;
  }
  return out;
}
