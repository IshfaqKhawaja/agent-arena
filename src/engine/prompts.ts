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
}

/** What the current directory is, for an agent that is about to work in it. */
function whereLine(ctx: PromptContext): string {
  return ctx.shared
    ? 'The current directory is the project itself, opened in a private view of your own: what you change here stays with you, and neither the real project nor the other agents see it.'
    : 'The current directory is your own private copy of the project.';
}

const OUTWARD =
  'You have your usual tools; use them to investigate and to build. Do nothing that reaches other people or shared systems: no messages, tickets, pull requests, pushes, deployments, feature flags or production data.';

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

- ${whereLine(ctx)} Investigate, then implement your solution by editing files here: your changes to the project go in this directory, and you do not commit, push or publish (the harness records your changes itself). Outside the project, use the machine as you normally would: its GPUs, data, caches and other folders.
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
- Your changes to the project go in this directory. Do not commit, and leave no scratch files behind.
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

Explain your decision briefly, then end your message with a JSON block:

\`\`\`json
{"winner": "<candidate id>", "confidence": 0.0, "reasons": "<why this one>", ${j.peerPick ? '"overrides": "<only if the winner is not the agents\' choice: what they got wrong>", ' : ''}"risks": ["<what could still be wrong>"], "followups": ["<what a person should check or do next>"]}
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
- State only what the change and the evidence above support. Do not mention the agents, the candidates or this process: write it as the author of the change would.

End your message with a JSON block:

\`\`\`json
{"commit_message": "<subject>\\n\\n<body>", "pr_title": "<title>", "pr_body": "<markdown>"}
\`\`\``;
}

const QUESTION_SHAPE =
  '{"question": "<one short question>", "why": "<what changes with the answer>", "options": ["<choice>", "<choice>"], "recommended": "<the option you would pick, or empty>"}';

/** Before the agents start: does the user need to be asked anything? */
export function intakePrompt(ctx: PromptContext, agents: string[], mayTalk = false): string {
  const talk = mayTalk
    ? `\n- First read what kind of request this is. If the user asks the agents to talk something over with each other (to discuss, debate, compare views, agree on an approach or a plan together), add \`"only_talk": true\` to the JSON block (leave the field out otherwise): then nobody builds anything on their own; the agents talk it through in turns, checking the project as they go, and you sum up what came of it. Set it only when a conversation between the agents is what was asked for, not for a task that merely needs thought. For a discussion, ask only what the agents cannot talk about without knowing.`
    : '';
  // Not "discussion": that reads as the talk after the reviews, which happens either way. And only
  // when it is true: a judge's reply that says `"only_talk": false` reads to the user as "the agents
  // will not talk", when they talk it over after the reviews whatever this says.
  const shape = '';
  return `You are the judge of a run in which ${agents.length} AI agent${agents.length === 1 ? '' : 's'} (${agents.map((a) => who(ctx, a)).join(', ')}) will work on the task below, each on its own${ctx.mode === 'solve' ? ', and you will later name the solution to adopt' : ', and you will later name the answer to adopt'}. Before they start, decide whether the user must be asked anything. You control what the user is asked.

${taskBlock(ctx)}
# What to do

- The current directory is a clean copy of the project. Look at whatever you need to understand the task. Do not change files.${talk}
- Ask only what would change what gets built or how you will judge it, cannot be found out from the project, and only the user can decide: a requirement, the scope, a choice between real alternatives, what counts as success.
- Do not ask what an agent can find by reading the code or running something, and do not ask the user to confirm the obvious. No questions is a good outcome: a clear task needs none.
- At most 4 questions, each answerable in a few words. Where the choice is between known alternatives, give 2 to 4 concrete options and say which you recommend.

Say in a sentence or two what you looked at, then end your message with a JSON block:

\`\`\`json
{${shape}"questions": [${QUESTION_SHAPE}]}
\`\`\`

Use \`"questions": []\` when nothing needs asking.`;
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
export function routePrompt(ctx: PromptContext, agents: string[], canAsk: boolean, direct = false): string {
  return `You are the judge of a team of ${agents.length} AI agent${agents.length === 1 ? '' : 's'} (${agents.map((a) => `${who(ctx, a)}, id \`${a}\``).join('; ')}). The user has sent a follow-up to work the team did earlier. You decide how it is handled: the user should get what they asked for with no more work than it needs.

${taskBlock(ctx)}
# What to do

- The first part of the task above is the follow-up; what came before it is under "Earlier in this conversation".
- The current directory is a clean copy of the project as it is now. Look at whatever you need. Do not change files.
- Choose one way to handle the follow-up:
  - \`answer\`: it is a question, or asks where something is, what was done, why, or how to use it, and no file has to change. You answer it yourself, now and in full. Check facts in the project before you state them (whether a file exists and where, what a function does). Your answer is all the user gets: nobody else works on it.
  - \`one\`: it asks for a change that one agent can make well: a fix, a tweak, a missing piece, the same thing in another format. Name the agent best placed, usually the author of the result being continued.
  - \`all\`: it is a new piece of work where several independent attempts are worth their cost.
${agents.length > 1 ? '  - `talk`: the user wants the agents to discuss, debate, argue or compare views among themselves, and nothing has to be changed yet. They talk to each other, one at a time, and you sum it up at the end. If the user singled out who should open, name that agent.\n' : ''}- When the user asks for something that needs a file created or changed, do not choose \`answer\` and tell them how to do it themselves: choose \`one\` or \`all\`.
${direct ? '- The user sent this follow-up to you, the judge, by name. Answer it yourself (`answer`) whenever no file has to change, even where an agent could also answer it.\n' : ''}${canAsk ? '- For `one` or `all` you may put questions to the user first, under the same rule as always: only what changes what gets built and only the user can decide. At most 4, each answerable in a few words, with 2 to 4 concrete options where the choice is between known alternatives.\n' : ''}
For \`answer\`, write your whole answer to the user as your message, in plain words, as you would say it to them. Then, in every case, end your message with a JSON block:

\`\`\`json
{"handle": "answer" | "one" | "all"${agents.length > 1 ? ' | "talk"' : ''}, "agent": "<agent id: for one, who does it${agents.length > 1 ? '; for talk, who opens, or empty' : ''}>", "why": "<one sentence>"${canAsk ? `, "questions": [${QUESTION_SHAPE}]` : ''}}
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
