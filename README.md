# Agent Arena

[![Visual Studio Marketplace](https://vsmarketplacebadges.dev/version-short/IshfaqKhawaja.agent-arena.svg)](https://marketplace.visualstudio.com/items?itemName=IshfaqKhawaja.agent-arena)
[![Installs](https://vsmarketplacebadges.dev/installs-short/IshfaqKhawaja.agent-arena.svg)](https://marketplace.visualstudio.com/items?itemName=IshfaqKhawaja.agent-arena)

Install from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=IshfaqKhawaja.agent-arena),
or with `code --install-extension IshfaqKhawaja.agent-arena`.

Give several coding agents one task, and they work on it the way good colleagues do: they put up
ideas, say what is wrong with each other's, take the part each is best at, work at the same time in
one folder, follow each other's thinking and step in when it goes wrong. A judge reads your request
first, checks the result as you would, and sends it back when something is missing. You read the
result and press **Apply to my project**.

![Claude and Codex at work on one task: what each is doing now, the ideas they put up and picked, and what they say to each other](docs/board.png)

It is a VS Code extension with a headless engine underneath (also usable as a CLI).

## Who can take part

The extension finds the agent tools on your machine: command-line agents on `PATH`, and the ones
that installed VS Code extensions carry with them (the Claude Code and Codex extensions both ship
their CLI). Of two copies, the newer one is used, and the panel says which it took.

| Tool | Found as | Models offered | Status |
|---|---|---|---|
| Claude Code | `claude`, or the `anthropic.claude-code` extension | what Claude Code offers your account, older models included; effort low to max | tested |
| Codex | `codex`, or the `openai.chatgpt` extension | what Codex offers your account, models it hides from its own picker included; effort per model | tested |
| Gemini CLI, Cursor Agent, OpenCode, GitHub Copilot CLI, Aider | `gemini`, `cursor-agent`, `opencode`, `copilot`, `aider` | default, or any model id you type | set up from each tool's documentation, not yet run against the real tool |
| Anything else with a command line | described in `.arena.json` | as you configure it | yours to test |

**New models show up by themselves.** The lists are not part of the extension: Claude Code and Codex
are asked what they offer, when a window opens, every hour while it stays open, and when one of
their extensions is updated. A model that came out since then is in the menus, and the panel says so.

A team can be any mix: three different tools, or the same tool three times with different models or
effort levels. Any of them can be the judge. Extensions that have no command line (Copilot Chat,
Cline, Roo Code, Continue, ...) are listed as found but cannot take part: nothing outside such an
extension can hand it a task.

## How a task goes

1. **It is understood first.** The judge reads your request, looks into the project where that
   helps, and says in a sentence or two how it understands it. Nothing has been copied or branched
   yet. A quick question is answered right there, in seconds. Something you only want done ("commit
   this", "start the server") is done directly in your project by one agent. If something only you
   can decide is open, you are asked.
2. **It gets a branch.** In a git project a branch `arena/<what it is about>` is made from the
   project as it is at that moment, uncommitted work included. Your files and the branch you are on
   stay as they are. A request that has nothing to do with the open project gets an empty folder of
   its own instead, and your project is left alone.
3. **They put up ideas.** Each agent puts what it believes in on the board as cards, from its own
   head, before it reads the others'. Then they weigh them: what speaks for it, what is wrong with
   it, how it would be better. When talk does not settle it, the cheapest experiment that tells two
   ideas apart does.
4. **They pick and work.** Whoever suits a card best takes it. All of them work at once, in the same
   folder, and tell each other what they find when they find it. A card is closed with what came of
   it, and someone who did not do it looks at it.
5. **The judge checks it.** Your test command runs first, if you gave one. What fails, or what the
   judge finds missing, goes back on the board as cards, and the same people carry on.
6. **You get the result:** what it does, in plain words, what was run and what it showed, and what is
   still uncertain. **See the changes**, then **Apply to my project**. If something you asked for can
   only happen in the real project (commit it, push it, restart it), **Apply, then do the rest** does
   that too.

![The result: what the judge says about it, what changed, and the report](docs/result.png)

### Three ways to work

| | |
|---|---|
| **Together** (default) | One result, made by all of them at once, as above. |
| **Compete** | Each builds a result of its own. They review each other, talk it over, and the best one wins or the best parts are combined. [More below.](#when-they-compete) |
| **Just talk** | They discuss it with each other and tell you what they came to. Nothing in your project changes. [More below.](#just-talk) |

### The board, and what they say to each other

- **At the top**, each agent with what it is doing right now: the command it runs, the file it
  changes, the thought it is on.
- **The cards** under it: whose idea it was, what the others think of it, who is on it, and what came
  of it. **Add a card** puts up one of your own; whoever suits it takes it.
- **Talk** opens and closes everything they say to each other, beside the board.
- **Work** shows every agent in full: what it thinks, runs and changes. **Side by side** there gives
  each a column over the whole page.
- **Details** holds the options, the scores, the models used and what they cost.

### In each other's heads

About once a minute, each agent hears what is going through the others' minds, as they think it. It
is not a message and wants no answer. But an agent that sees a thought going wrong, or knows what the
other is looking for, steps in: it names the thought and says where to take it instead. The other
stops and weighs that before it goes on, and follows it or says why not. You see both on the board.

A message reaches Claude and Codex in the middle of their work, between two steps. So that a long
command does not make an agent deaf, Claude's commands move to the background after 45 seconds, and
it goes on listening and working while they run.

Off: **Details → Follow each other's thinking**, `"minds": false`, `--no-minds`. What is passed on is
what the tool gives out of the thinking: a summary for Claude, a line per step for Codex, nothing for
a custom agent that prints none.

## When they compete

| Step | What happens |
|---|---|
| Propose | All agents work at the same time, each on a result of its own. They can talk while they do. |
| Test | The test command runs on every result. Results are recorded per case. |
| Review | Each agent reads the others' diffs, reports and scores, says what a common solution should keep, and may raise a question only you can decide. |
| Talk it over | They talk, one at a time, each seeing everything said so far: concede a point, defend a choice, ask. |
| Plan | The judge decides whether a common solution is worth writing, and who writes it. Say it in the task if you want it a certain way ("combine them using Claude", "do not merge"). |
| Common solution | The chosen writer takes the best of each. The others approve it or name the exact changes they require, and the tests run again, up to the number of rounds you set. |
| Judging each other | Each agent ranks every finished result, its own included. |
| Judge | The judge reads everything, the rankings included, and names the winner. If it picks another than the agents did, it must say what they got wrong. Without a judge the ranking decides. |

It takes about twice as long as the slowest agent alone, and it is worth it when you want
independent attempts to compare: a design with several good answers, or a test command that can tell
which one is right.

### The talk after the reviews

- **One speaks at a time** and sees everything said so far, so an answer comes in the next message,
  not a round later. The first time an agent speaks it is also handed what the others wrote about
  its work.
- **Who speaks next:** an agent a message is put to; otherwise whoever has waited longest and still
  has something to answer.
- **No fixed length.** It goes on for as long as the agents have something to settle, and ends
  when nobody has anything left to answer. The judge looks in after every few messages and closes
  it only when they agree or go in circles.
- **Who reads it:** the judge when it decides whether to combine the results and when it picks the
  winner, and whoever writes the combined result. An agent that changes its mind about which result
  to build on says so, and that counts from then on.

If you want it shorter, **Talk it over after the reviews** under **More options** offers a few
messages each, one each, or none; in the config file that is `"discussion": "unlimited"` (the default), a
number of messages per agent, or `0`; on the command line `--discuss n`.

### Looking over each other's shoulder

On by default when they compete: an agent that has misread the task is caught after three
minutes rather than thirty. Turn it off when you want the results fully independent, with nobody
seeing another's work before every result is finished: **Look over each other's shoulder** in
the options, at any time, also while they work; `"watch": "off"` in the config file, or `--no-watch`
on the command line.

- **A look.** Every three minutes (`"watchEverySec"`), each agent still working is looked at by one
  of the others, who take turns. The one who looks is shown the other's latest thinking, its
  commands and the files it has changed, and may open those files. It is told to speak only when
  the other is going off course: it has misread the task, works on something nobody asked for,
  relies on something that is not true of the project, keeps hitting the same failure, fits its
  change to the test cases, or is about to break something. A different way of solving the task is
  not a reason to speak, and most looks end with nothing said.
- **A remark.** The agent it is for reads it in the middle of its step, as soon as the command it is
  running ends, says in a sentence or two what it does about it, and goes on. It is told that this
  is another agent's view and not an instruction: it checks the point and may reject it. A
  custom agent takes no message while it works, so it reads the remark when its step ends.
- **The results stay independent.** A look is a turn beside the looker's own work, in a session
  and a folder of its own. Only the remark crosses over.
- **What it costs.** One short turn per look. A seat on Auto uses its cheap model for it. An agent
  that has done nothing new since it was last looked at is skipped.

## Just talk

Pick **Just talk** on the start screen, or switch it on under a finished run, and write what they
should talk about ("argue about whether to cache this", "Codex, challenge Claude's approach"). A
request that plainly asks for a discussion becomes one by itself, because the judge reads it that way.

- **Nothing is built.** No code is changed and no result is picked.
- **They carry on where they were.** Each agent talks in the copy of the project it already has from
  the run above, and in the same session with its tool, so it still knows what it built and said. If
  those are gone (an older run, a deleted copy), it gets a fresh copy and is told what came before.
- **Who opens:** the agent you call on by name at the start of your message; otherwise the first
  one in the team.
- **The judge moderates.** It looks in after every few messages, may name who speaks next, and
  closes the conversation when the agents agree or go in circles.
- **It ends** when nobody has anything left to answer, when the judge closes it, or when you press
  **Wrap up the discussion**. There is no limit on the number of messages.
- **What came of it.** The judge sums it up: what they agreed on, what is still open, what it
  recommends. **Do what they agreed** starts a normal run in the same conversation with the
  instruction shown under the button. **Say more to them** carries the discussion on with what you say
  next.

Without a judge the agents still talk; nobody moderates or sums up.

**You take part.** A message you send while they talk goes into the conversation as a turn:
nobody redoes anything, the next speaker reads it, and an agent you address answers next. What you
say there also counts for the steps that follow.

**What stops a conversation that never settles.** With a judge in the team, the judge: it is told
to close a conversation that repeats itself. With no judge nobody is watching, so there a
conversation stops after 40 messages at the latest. If you want a stop of your own in every case,
set `"talkLimit"` in the config file to a number of messages; a discussion stopped that way has a
**Let them go on** button.

Each message is one agent turn, and the judge takes one turn for every four messages or so, plus
one for the summary of a discussion you started. With no limit, a hard question can cost many
turns: that is the point of it, and **Wrap up the discussion** or **Stop** ends it whenever you
want.

## Your project and the result

### When the result is ready

| Setting | What happens |
|---|---|
| **Ask me first** (default) | It goes into your project when you press **Apply to my project**, in the panel or on the notification. |
| **Put it into my project** | It goes in as soon as the run ends. If it does not fit any more, it is left for you to apply. |
| **I pick among the results** | When they compete: nobody picks. **Use this one** makes one the result, puts it on the branch and applies it. |

An applied result has an **Undo** button that takes its changes out of your project again. Applying
never commits anything. In a config file the setting is `"apply": "approve" | "auto" | "manual"`.

### In your project folder, with the changes kept apart

On Linux nothing is copied. The agents work in the project folder itself, at its usual path, through
a view: the project underneath, read-only, and on top of it a private layer that holds only the files
they changed, added or deleted. Working together, they share one view, so a file one of them saves is
there for the others at once. When they compete, each has a view of its own.

- **Starting takes no time and no disk.** A project of 8 GB (models, a nested `node_modules`, a
  virtual environment) opens for three agents in about a tenth of a second and 100 KB. Copying it
  took 8 minutes and 12 GB.
- **Everything is there.** Dependencies, virtual environments, local data and the files git ignores
  are in the view as they are in the project, at the same paths. What was installed for the project
  works for the agents and for the test command; `sandbox.link` is not needed.
- **Your files are never written.** What they change exists only in that layer until you apply
  the result.
- **Long jobs keep running.** A training run or a server an agent starts detached (`setsid nohup
  … &`) goes on after the agent's turn ends, as it would in your own terminal, and keeps writing
  into that agent's view. The agent is told how to start one and reports its process id and log.
- **A result is exactly what the agent touched,** compared with what the project had: changed, new
  and deleted files, tracked by git or not. Files git ignores are left out, as with copies.

The view is made with bubblewrap (the `bwrap` command, present on most Linux desktops; no root
needed). Before a run the extension tries it on the project: one change made inside a view must not
reach the project. If that fails, or `bwrap` is missing, they get a copy instead (one for the team,
or one each when they compete) and the run's log says why. Copies are also used:

- on macOS and Windows (where the disk supports it, as APFS does, a copied file shares its data with
  the original until one of them changes);
- when `sandbox.base` is a commit and not the project as it is now;
- for a folder inside a larger repository, a linked work tree, and repositories with submodules or
  a sparse or partial checkout;
- when you set `"sandbox": { "mode": "copy" }`. `"shared"` insists on sharing and stops the run
  with the reason when it cannot.

What is different from a copy:

- **The agents see the project as it is, not as it was.** A file you edit while they work changes
  for them too, unless they already changed it themselves. A result never undoes such an edit: for
  a file git tracks the result is measured against what git had, so applying it merges or reports a
  conflict; for a file git does not track the result counts the file as new, and applying it
  reports that the file is in the way.
- **The tools run in the project's own path.** Claude Code and Codex read the project's
  instructions, local settings and memory as they do in your own sessions, their sessions are
  listed with the project's, and Codex notes the project as trusted.
- **Only the project folder is layered.** A command that writes somewhere else (a global cache, a
  database, a container that mounts the project from the host) acts on the real thing. That is the
  same in a copy.
- **No root inside a view.** `sudo` and other programs that switch user do not work there.

### Disk

- **Large files are not copied or stored.** A file over 50 MB that an agent writes (a checkpoint, a
  dataset, a log) stays where it is, and is left out of the result and the run's record; the run's
  notes name it, so you can copy what you want to keep. In a copy, a large file of the project is
  cloned where the disk can (it then takes no space) and linked to the original elsewhere.
- **Old copies are removed.** Copies of the project are kept so that a follow-up can carry on in
  them, for the three most recent conversations of a project, along with those of runs that were
  stopped before their result, which a follow-up carries on in. Older ones are deleted when a run
  ends, unless a process still works in one. The runs themselves (results, transcripts, notes)
  stay.

### The branch

In a git project every run that builds something gets a branch at the start,
`arena/<what it is about>`, made from the project as it is then. What you had not committed is its
first commit, "Work in progress when the agents started". When the run ends the result goes on it as
one commit, in your name, with a commit message written for it. Nothing is checked out, nothing is
pushed, and your files and your current branch stay as they are. A run that ends without a result
takes its branch away again.

If you have uncommitted changes when you switch to the branch, git will ask you to commit or stash
them first.

There is no branch for a folder that is not a git repository or lies inside a larger one, for
repositories with submodules or a sparse or partial checkout, when they only answer or talk, or when
you turn it off (**Save the result on a new branch**, `"branch": false`, `--no-branch`).

Where copies are used, a copy has its own small repository built on your history. It has no remote
and is not a worktree of your project, so an agent cannot push or move anything of yours from it.

## Use it in VS Code

1. Open a folder. Click the Agent Arena button at the top right of the editor, the icon in the
   activity bar, or run **Agent Arena: New Run**.
2. Write what you want done, or ask a question. Under the box are the team (click an agent to change
   its tool, model or effort), how they work, what they may run, whether they may ask you questions,
   and what happens when the result is ready. **More options** has the rest.
3. Press **Start** (Enter; Shift+Enter for a new line). If the judge has questions, they open in
   place of the message box, one at a time, and the status bar says the run needs your answer. Use
   ↑↓ and Enter, or press a choice's number; the last row takes an answer in your own words. Esc
   leaves a question to the agents.
4. When the run ends, the result comes into view: read it, press **See the changes**, then **Apply
   to my project**.

The options are also under **Details** during a run, where most of them count at once. What you
picked last is picked the next time.

### Skills, the same for every agent

Type `/` (or `$`) in a message box to pick from the skills on this machine: those of Claude Code,
of Codex and its plugins, and the shared ones in `~/.agents/skills`, for you and for the project.
Or write `/caveman` or `$caveman` in the task yourself.

Each tool calls skills its own way (Codex takes `$caveman` anywhere, Claude Code runs `/caveman`
only at the start of a prompt), and a skill is often installed in one tool and not the other. So
every agent gets the same thing: the skill's own file, to read and follow, in every step of the
run. A skill only one tool has works for all of them, and they all work by the same instructions.
Only names of installed skills are taken this way, so `/tmp/x` and `$HOME` stay as they are.

### Attaching files

**Attach** in the box adds to the task: files (code, documents, images), a folder, the file open
in the editor, or the text selected in it. You can also paste a picture into the box, or hold Shift
and drop files on it. What is attached shows as chips above the team; × removes one.

Every agent finds the attachments, and the task names them. A file of the project
is named by its path. Anything else (a file from outside the project, an ignored file, a pasted
picture) is copied into `.arena/attachments/` of each copy, which is never part of an agent's
changes (with a shared folder: one copy for all, outside the project). Something over 200 MB is
not copied; the agents read it where it is.

### Models

Click an agent's model to pick its tool, its model, and how hard it thinks. The lists come from the
tools themselves, so a new model is there without an update of this extension.

- **Default** (what an agent starts with): no model is passed, so the agent runs as it does when
  you run it yourself. The choice names the model set in the tool.
- **Auto** (what the judge starts with): the seat changes model with the step. Each step asks for a
  strength and the seat answers with its own model of that strength.

  | Step | Strength |
  |---|---|
  | Working on it, writing a common solution, judging | strong |
  | Reading your request, reviewing, deciding on the merge, voting | balanced |
  | Commit message and PR text, looking over a shoulder | cheap |

  | Tool | strong | balanced | cheap |
  |---|---|---|---|
  | Claude Code | the newest Fable, high effort | the newest Sonnet, medium effort | the newest Haiku, low effort |
  | Codex | its model at high effort | at medium effort | at low effort |

  A new Claude family that Claude Code describes as the one for the hardest work takes the strong
  place by itself, and where your account lacks one of these, the next takes its place. Codex changes
  effort and not model, because its catalog does not say which of several models is the stronger.
  **More options** changes which strength a step gets.
- **A named model**: the seat keeps it for the whole run, with the effort you pick. A Claude family
  name (Opus, Sonnet) always runs that family's newest model; an exact older one stays what it is.
- Where the tool's own setting is known not to work for your account, **Default** is greyed out and a
  working model is used.
- **Another model**: type the exact name of one that is not in the list.

If the account refuses a model in the middle of a run, the agent switches to a model of the same
tool that works, says so, and the step goes on. When Fable's limit is reached, Opus stands in at the
same effort. A limit is remembered until it resets (in `~/.agent-arena/limits.json`), so later runs
start on the stand-in.

**During a run**, the same menu on an agent's tile changes its model from its next step on. Another
model of the same tool keeps the conversation. Another tool takes the seat over in the same folder,
and starts with a handover: who had the seat, its last reply, and its whole transcript to read.

### Saying something while they work

The box at the bottom is for talking to the team while it works. Nothing stops for it.

- **To the judge** (where the box points when there is one): it answers right away, beside the
  agents' work. It sees what every agent is doing, answers you, and passes on what an agent has to
  hear as a complete instruction. You do not have to word things well: "whats codex doing, is
  everything getting fixed??" is enough. Through the judge you can change what they do, ask what they
  found, have them compare notes, or stop the run.
- **To one agent:** Claude and Codex read it in the middle of their work, answer, and go on, taking
  an instruction in from there. A custom agent reads it when its step ends.
- **To everyone:** each takes it in, and the judge answers you.

**Attach** adds files, a folder, the open file or the selected text to a message; you can paste a
picture, or hold Shift and drop files. An agent that is not in the run is brought in with **Call it
in**, or by writing to it.

**After the run** the same box takes a follow-up, and the conversation stays on screen. The team is
told everything asked, said and decided so far. The judge reads it first and decides how much work it
needs:

| The follow-up is | What happens |
|---|---|
| A question ("where is my PDF?", "why this way?") | The judge answers it itself. |
| Something to do in the project ("commit it", "run it") | One agent does it there. A result that is needed for it and not applied yet is put in first, and it says so. |
| A small or clear change | One agent does it, and can call a teammate in. |
| A new piece of work | The whole team works on it. |
| Something to discuss | They talk it over, and nothing is built. |

You can also send it to someone by name in the picker beside the box. **Change team or settings**
takes it to the start screen instead.

### Tasks side by side

Each Agent Arena tab has a run of its own. **New tab** in a run's top bar (or **Agent Arena: New
Tab** in the Command Palette, or the window icon on the Runs list) opens another tab with the start
screen, and a task started there runs beside the first: its own agents, conversation and **Stop**.
The arrow at the top left of a run that is going opens the new task in a tab of its own, so the run
stays on screen. Each tab is titled with its task; the status bar counts the runs going and says when one
of them needs your answer, and a click on it opens that tab. A tab closed while its run goes on
comes back with its run when you open Agent Arena again. Runs side by side cost what they would
one after the other, at the same time.

Every run is kept: the prompt, your answers and messages, each agent's whole transcript, every
candidate, review, vote and the verdict. **Recent** on the start screen and the Runs list in the
side bar reopen any of them.

Runs are kept per project, in `~/.agent-arena/projects/` under the folder's path, and runs started
from the CLI in that folder are in the list too.

## What the agents may use

They run what they need by themselves: nobody has to approve each command.

| Setting | Claude Code | Codex |
|---|---|---|
| Runs commands, with a safety check (default) | Auto permission mode: all tools, your MCP servers, skills, browser and web, each action checked by Claude Code's own safety classifier | Full access, as with `--yolo`: the whole machine (GPUs, data, caches, network), your MCP servers, no approval prompts |
| Runs every command, no checks | Everything, with no safety check (`bypassPermissions`): commands that reach outside the project run too, such as restarting a service | The same |
| Works on the files only | Edits and shell in the agents' folder, no MCP tools | Its sandbox with writes limited to the agents' folder, network off |

When Claude's safety check stops a command, the panel shows the command above the message box, and a
notification does too. **Let it run** switches the checks off for the rest of that run, and the agent
carries on from there; **Leave it** leaves it. Each is asked once. Your project itself stays protected either way: what
they change goes into it only when you apply the result. Where no-checks mode is not allowed (an
organization policy, running as root), Claude stays on its safety check and the run's notes say so.
In the config file the setting is `"access": "full" | "unchecked" | "restricted"` on an agent.

By default an agent works as it does when you run it yourself: the same tools, MCP servers, model,
GPUs and terminal, subagents included, and no time limit on a turn.

**Helpers of their own** (subagents) are allowed by default. A helper runs beside the agent on the
seat's own model, so five of them on the strong model are six sessions at once, and that has used up
a plan's 5-hour limit in ten minutes. For one agent per seat, turn it off in the options, set
`"subagents": false` in the config file, or use `--no-subagents`.

When the judge reads, reviews or checks, it may not edit files, and anything it changes anyway is
discarded. Every prompt tells the agents not to reach other people or shared systems (messages,
tickets, pull requests, deployments, production data) unless you asked for exactly that. That is an
instruction, not a wall: with full tools an agent has the same connectors you have.

## Configuration: `.arena.json` in the project root

Optional. Without it, the team is whatever the panel shows. **Agent Arena: Create or Open Config**
writes a sample.

```json
{
  "ask": "always",
  "mode": "solve",
  "style": "together",
  "minds": true,
  "maxRounds": 2,
  "discussion": "unlimited",
  "talkLimit": 0,
  "watch": "peers",
  "watchEverySec": 180,
  "grace": 0,
  "peerVote": true,
  "subagents": true,
  "liveTalk": true,
  "lead": "auto",
  "writeup": true,
  "branch": true,
  "apply": "approve",
  "routing": { "review": "cheap" },
  "test": { "command": "pytest --junitxml=report.xml", "junit": "report.xml", "timeoutSec": 1800 },
  "sandbox": { "mode": "auto", "base": "working", "link": ["node_modules", ".venv"], "setup": "" },
  "limits": { "agentTimeoutSec": 0, "retries": 1, "diffChars": 40000 },
  "agents": [
    { "id": "mine", "type": "custom", "label": "My agent", "command": "my-agent",
      "args": ["--prompt-file", "{promptFile}"], "promptVia": "file" }
  ]
}
```

Agents written here appear in the panel's **Add agent** list next to the detected tools.

| Agent key | Meaning |
|---|---|
| `type` | `claude`, `codex` or `custom` (any command). |
| `model`, `effort` | Passed to the CLI. Empty: its own default. `"model": "auto"` changes model with the step. |
| `tiers` | For `auto`: the seat's own `strong`, `balanced` and `cheap` models, each `{ "model": ..., "effort": ... }`. Claude Code and Codex have built-in ones; a `custom` agent on `auto` must give them, and takes them as `{model}` and `{effort}` in `args`. |
| `access` | `full` (default), `unchecked` or `restricted`, as in the table above. |
| `subagents` | `true`: this seat may start subagents of its own. Default: the run's `subagents`, which is `true`. |
| `command` | The executable. Required for `custom`. |
| `args` | `claude`/`codex`: extra arguments, appended. `custom`: the whole argument list. |
| `env` | Extra environment variables. `null` removes one, e.g. `{"ANTHROPIC_API_KEY": null}`. |
| `promptVia` | `custom` only: `stdin` (default), `arg` (`{prompt}`), or `file` (`{promptFile}`). |

A custom agent runs with its copy of the project as working directory and prints its answer on
stdout. `{prompt}`, `{promptFile}`, `{cwd}` and `{workspace}` are replaced in `args`. The prompt file
is written inside the copy (`.arena/`), so tools that only read under their working directory can
open it. It needs no memory between turns: every prompt is complete on its own.

`style` is `together` (one result, made by all of them in one folder) or `compete` (each builds its
own). `minds` lets agents who work together follow each other's thinking. `maxRounds` is how often the
work is taken up again after a check. `discussion`, `talkLimit`, `watch`, `grace`, `peerVote`,
`liveTalk` and `lead` matter when they compete; working together, `lead` can name the agent that writes the report.

`ask` is `never`, `start` or `always`. `judge` takes the agent keys, or `null` for no judge. `lead`
says who writes the common solution: `auto` (the judge decides whether one is written and by whom),
`best` (always, by the author of the leading candidate), `judge` (always, by the judge), or an agent
id. `routing` changes the strength a step asks of seats on `auto`: the steps are `ask`, `propose`,
`watch`, `review`, `plan`, `merge`, `vote`, `judge` and `writeup`; the strengths `strong`, `balanced` and
`cheap`. `discussion` is how long the agents talk to each other after reviewing: `"unlimited"`, a number of
messages per agent, or 0 for not at all. `talkLimit` stops a conversation that has no limit of its
own after that many messages; 0 means no stop. The conversation runs at the strength of the
`review` step. `watch` is `"off"` or `"peers"`: with `peers` the agents look at each other while they
work, every `watchEverySec` seconds, and say so when one is going off course. `grace` is how long a
slow agent is still waited for once another's result passes every test, as a multiple of the time
that result took (at least a minute): `1` gives it as long again, `0` (the default) always waits.
An agent still on its first result when that time is up is stopped, and the run goes on without
it. It needs a test command. `liveTalk` (default `true`) gives the agents `say` and `listen` to talk to
each other while they work. `subagents` (default `true`) lets an agent start subagents of its own.
`writeup: false` leaves out the commit message and PR text; `branch: false` leaves out the
branch the result is saved on.

### Tests

The test command runs in each candidate's copy with `ARENA_WORKSPACE`, `ARENA_SANDBOX`,
`ARENA_CANDIDATE` and `ARENA_RUN_DIR` set. Cases are read from the first of these that exists:

1. `test.report`: a JSON file the command writes.
2. `test.junit`: a JUnit XML file or folder (pytest `--junitxml`, jest-junit, go-junit-report, ...).
3. A JSON object with a `cases` key on stdout.
4. The exit code, as a single case.

```json
{"cases": [{"id": "clip-1", "pass": true, "score": 0.91, "detail": "..."}]}
{"cases": {"clip-1": true, "clip-2": 0.4, "clip-3": {"pass": false, "detail": "..."}}}
```

A case that only reports a number passes at or above `test.passScore` (default 0.5). Tests run one
candidate at a time unless `test.parallel` is true.

### How the agents get the project

| Key | Meaning |
|---|---|
| `sandbox.mode` | `auto` (default): the agents share the project folder, each with its own layer of changes, where the system can do that; else a copy each. `shared`: share, or stop with the reason. `copy`: always copy. |
| `sandbox.base` | `working` (default): tracked and untracked files as they are now, minus ignored files. `head` or any git ref: that commit. |
| `sandbox.link` | Copies only. Paths symlinked into each copy instead of copied: dependencies, caches, data. Ignored files are not copied, so list here what the tests need. |
| `sandbox.setup` | A shell command run once for every agent before it starts (install, build). What it leaves is not counted as the agent's work. |
| `sandbox.root` | Where the layers or copies go. Default: `<system temp>/agent-arena/<run id>/`. Must be outside the workspace. |

## CLI

```
npm run build
node out/cli.js detect
node out/cli.js run "Fix the flaky date parsing" --test "npm test"
node out/cli.js run "Speed up the parser" --style compete --agents claude:opus:high,claude:sonnet,codex
node out/cli.js run "Is an event queue worth it here?" --talk
node out/cli.js clean
```

`node out/cli.js help` lists every option: who takes part (`--agents`, `--judge`), how they work
(`--style together|compete`, `--talk`, `--no-minds`), what they may run
(`--access full|unchecked|restricted`), tests, attachments, the branch and applying the result. In a
terminal the judge's questions are asked on the command line, and a line you type while the agents
work is sent to them (`@agent-id text` for one agent). Run records go to
`~/.agent-arena/projects/<project path>/runs/<run id>/`, the same folder the panel lists for that
project: `state.json`, `patches/`, `tests/`, `transcripts/`, and every prompt and reply in `turns/`.

## What to know before relying on it

- **Cost.** Working together, a run is one long turn per agent plus one or two short ones of the
  judge; following each other's thinking adds a few lines to each every minute. A quick question is
  one short turn of the judge. Competing costs more: roughly 3 turns per agent, plus one per message
  when they talk it over, plus 2 to 4 judge turns. Measured on one task of the benchmark in `bench/`:
  Claude Opus alone used $0.83; a competing run of Claude Opus and Codex with a Sonnet judge used
  $2.46 on the Claude side, plus what Codex used.
- **Time.** Competing takes about twice as long as the slowest agent alone. Set **Wait for a slow
  agent** (`grace`) to stop waiting once a result passes every test.
- **When a plan's limit is reached.** A limit of one model ("You've hit your Fable limit") sets that
  model aside until it resets, in this run and the next ones (Opus stands in for Fable): every seat that uses it, the judge included, moves to the
  seat's next model in the same step (a seat on Auto takes its next strength), and the run's notes say
  so once. A seat with a fixed model and nothing to move to stops; the rest carry on. A limit of the
  whole account (5-hour, weekly, out of credits) stops the step that met it, and nothing more is asked of
  the seats on that account until you make room: log in with another account in that tool (Arena notices
  the new login), pick another model or tool for the agent, write to it, or press **Try again** on it. The
  stopped step then carries on where it was, in the same folder, with what you wrote. It waits for that
  while the others still work, or 15 minutes when it works alone. An agent that stopped for another
  reason while the team works together comes back the same way. What was finished before still counts, and agents on other tools carry on. For the next message, **Change team or settings** under the box picks other models.
- **Wait for a slow agent stops on the visible tests.** In the benchmark it cost a task: Codex
  passed the tests the agents could see after 3 minutes, Claude was stopped 3 minutes later, and
  Codex's solution failed 5 of 55 hidden tests that the full arena passed. Use it only when your
  test command is thorough.
- **The dollar figures.** They are what the agent itself reports. When Claude runs on your claude.ai
  login the figure is what the work would cost at API prices: it counts against the limits of your
  plan and is not charged, and the panel shows it as "≈ $0.52, not billed". A plain "$0.52" ran on
  an API key. Codex on a ChatGPT account reports no figure.
- **Overfitting.** Agents see the test cases they are scored on. Keep a second set they never see
  for the final check.
- **Codex records every folder it runs in** as trusted in `~/.codex/config.toml`. Deleting a run or
  its sandboxes removes exactly those entries again. When the agents share the project folder, the
  folder Codex records is the project itself, and that entry stays.
- **An exported `ANTHROPIC_API_KEY` overrides the claude.ai login.** If the key is refused, the
  Claude adapter retries with the login. The run's notes (under **Details**) say so once; nothing
  about it appears in an agent's lane.
- **Working together is not independent.** They influence each other, which is the point. When you
  want attempts that do not know of each other, let them compete, and turn off talking and looking
  over each other's shoulder.
- **A run does not survive a window reload.** It is marked stopped; its finished candidates and
  transcripts stay readable. Send a follow-up in its conversation to carry on: after a run that was
  stopped (or failed) before its result, every agent picks up where it was, in the same folder and
  the same session, and is shown what they said to each other in it.

## Not built yet

- **Opening the pull request.** The run puts the result on a branch and writes the PR text; pushing
  the branch and opening the PR stay with you, unless you ask for it.
- **Choosing across tools by price** (say, one tool for research and another for the write-up).
  Auto picks within each seat's own tool.
- **Extensions without a command line** (Copilot Chat, Cline, ...). They would need an agent loop
  written on VS Code's language-model API.
- **Windows** is untested.

## Develop

```
npm install
npm test          # engine tests with scripted agents (no model calls)
npm run package   # builds agent-arena-<version>.vsix
```

`src/engine/` has no dependency on VS Code. `src/extension.ts` is the panel host, `media/` the panel.

### Releasing

```
npm version patch -m "Agent Arena %s: what changed"   # or minor; bumps package.json, commits, tags
git push --follow-tags
```

The tag starts [the release workflow](.github/workflows/release.yml): it checks that the tag matches
`package.json`, runs the tests, publishes the `.vsix` to the Marketplace and creates a GitHub release
with it attached. It publishes with the Marketplace's Trusted Publishing, so no token is stored: the
publisher's **Trusted Publishing** page has a policy for this repository and `release.yml`.

## Licence

MIT. See [LICENSE](LICENSE).
