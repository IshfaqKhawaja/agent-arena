import * as fs from 'node:fs';
import { scoreboardText } from './score';
import type { Candidate, Clarification, Mode, Review, TalkMessage, UserQuestion, Verdict, Vote } from './types';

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
}

/** What the current directory is, for an agent that is about to work in it. */
function whereLine(ctx: PromptContext): string {
  return ctx.shared
    ? 'The current directory is the project itself, opened in a private view of your own: what you change here stays with you, and neither the real project nor the other agents see it.'
    : 'The current directory is your own private copy of the project.';
}

const OUTWARD =
  'You have your usual tools; use them to investigate and to build. Do nothing that reaches other people or shared systems: no messages, tickets, pull requests, pushes, deployments, feature flags or production data.';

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

export function proposePrompt(ctx: PromptContext, self: string, others: string[]): string {
  const rivals = others.length ? others.map((o) => who(ctx, o)).join(', ') : 'none this run';
  if (ctx.mode === 'discuss') {
    return `You are ${who(ctx, self)}, one of several AI agents given the same question. Other agents: ${rivals}.

${taskBlock(ctx)}
# How this works

- ${whereLine(ctx)} Read whatever you need. Do not change files: this is a research question, and your written answer is the result.
- The others answer independently and you cannot see their work yet. Afterwards each of you reads the others' answers, and together you settle on one common answer.
- Ground every claim in something you checked (a file and line, a command and its output). Say plainly what you could not verify.

# Finish with

Your answer, then a short list titled "Not verified" with anything you are unsure of.`;
  }
  return `You are ${who(ctx, self)}, one of several AI agents given the same task. Other agents: ${rivals}.

${taskBlock(ctx)}
# How this works

- ${whereLine(ctx)} Investigate, then implement your solution by editing files here. Change nothing outside this directory, and do not commit, push or publish: the harness records your changes itself.
${ctx.shared ? '' : `- The original project is at ${ctx.workspace}. Treat it as read-only (it is where installed dependencies and local data live).\n`}- ${OUTWARD}
${testLine(ctx)}- The others work independently and you cannot see their work yet. Afterwards each of you reads the others' solutions and the scoreboard, and together you settle on one common solution.
- Solve the general problem. A change that special-cases individual test cases will be rejected in review.
- Leave no scratch files behind: everything left in this directory counts as part of your solution.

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
- Change nothing outside this directory, do not commit, and leave no scratch files behind.
- ${OUTWARD}`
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

export interface JudgeInputs {
  candidates: Candidate[];
  reviews: Review[];
  votes: Vote[];
  consensus?: string;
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

# How to judge

- ${j.own ? `The current directory holds candidate \`${j.own}\`, which you wrote yourself in an earlier step. Hold it to the same standard as the others` : 'The current directory is a clean copy of the project before anyone\'s changes'}. Do not change files. Read the patches and the test output yourself where the reports are not enough.
- ${ctx.mode === 'solve' && ctx.testCommand ? 'Test results are the ground truth for what works. Your job is what tests cannot see: whether a change solves the general problem or is fitted to the cases, correctness risks, needless scope, and how well it fits the codebase.' : 'Nothing was scored automatically, so weigh the evidence each candidate gives: what was actually checked, against what is only asserted.'}
- Agreement among the agents is evidence, not proof. You may pick an original candidate over the common one if the common one is worse.
- You must pick one of the candidate ids listed above.

Explain your decision briefly, then end your message with a JSON block:

\`\`\`json
{"winner": "<candidate id>", "confidence": 0.0, "reasons": "<why this one>", "risks": ["<what could still be wrong>"], "followups": ["<what a person should check or do next>"]}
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
    ? `\n- First read what kind of request this is. If the user asks the agents to talk something over with each other (to discuss, debate, compare views, agree on an approach or a plan together), set \`"discussion": true\`: then nobody builds anything on their own; the agents talk it through in turns, checking the project as they go, and you sum up what came of it. Set it only when a conversation between the agents is what was asked for, not for a task that merely needs thought. For a discussion, ask only what the agents cannot talk about without knowing.`
    : '';
  const shape = mayTalk ? '"discussion": <true or false>, ' : '';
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
}

/**
 * The user wrote to the judge in the middle of a run. The agents go on working; the judge looks at
 * what each of them is doing, answers, and puts to the agents whatever has to reach them.
 */
export function steerPrompt(ctx: PromptContext, i: SteerInputs): string {
  const agent = (a: AgentPicture): string => {
    const lines = [`## ${who(ctx, a.id)} (id \`${a.id}\`): ${a.status}${a.activity ? `, ${a.activity}` : ''}`];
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
- \`kind\`: \`"do"\` when the agent's work has to change (it takes this into the step it is on; one that has finished its own result takes it up again, as long as the others are still on theirs), \`"ask"\` when you only want an answer from it (its work goes on untouched). Each agent you write to answers the user itself, right under your reply, as soon as its current step ends. Write to nobody when your own answer is enough.
- \`stop\`: true only when the user asks for the whole run to be stopped.${i.talking ? ' `wrap`: true to bring the agents\' conversation to a close now.' : ''}

Reply with your answer to the user as plain text, and end with a JSON block:

\`\`\`json
{"tell": [{"to": "<agent id, or all>", "kind": "<do or ask>", "message": "<what you put to that agent>"}], ${i.talking ? '"wrap": false, ' : ''}"stop": false}
\`\`\`

Use \`"tell": []\` when no agent has to hear anything.`;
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

/** An agent whose result was finished takes in what reached it afterwards: the task again, and what is new. */
export function reworkPrompt(task: string, notes: string, solving: boolean): string {
  return `${task}

# After you finished

You already did this work in this folder, and what you did is still here. After you finished, this reached you:

${notes}

It is part of the task; where it differs from the task, it wins. ${solving ? 'Change your work in this folder where it calls for it' : 'Change your answer where it calls for it'}, and leave the rest as it is. Then give your reply to the instructions above again, complete and in the same format. It replaces your earlier reply.`;
}

/** A follow-up to an earlier run: the judge decides how much work it needs, and may answer it itself. */
export function routePrompt(ctx: PromptContext, agents: string[], canAsk: boolean): string {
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
${canAsk ? '- For `one` or `all` you may put questions to the user first, under the same rule as always: only what changes what gets built and only the user can decide. At most 4, each answerable in a few words, with 2 to 4 concrete options where the choice is between known alternatives.\n' : ''}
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
