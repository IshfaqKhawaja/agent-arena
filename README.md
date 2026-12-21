# Agent Arena

[![Visual Studio Marketplace](https://vsmarketplacebadges.dev/version-short/IshfaqKhawaja.agent-arena.svg)](https://marketplace.visualstudio.com/items?itemName=IshfaqKhawaja.agent-arena)
[![Installs](https://vsmarketplacebadges.dev/installs-short/IshfaqKhawaja.agent-arena.svg)](https://marketplace.visualstudio.com/items?itemName=IshfaqKhawaja.agent-arena)

Install from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=IshfaqKhawaja.agent-arena),
or with `code --install-extension IshfaqKhawaja.agent-arena`.

Give several coding agents the same prompt. Each works on the project without seeing the others'
changes and without touching your files, the harness scores every result case by case, the agents review each other, one of them writes a common
solution, the others vote on it, and a judge names the winner. You look at the scoreboard and the
diffs and decide what is applied to your workspace.

It is a VS Code extension with a headless engine underneath (also usable as a CLI).

## Who can take part

The extension finds the agent tools on your machine: command-line agents on `PATH`, and the ones
that installed VS Code extensions carry with them (the Claude Code and Codex extensions both ship
their CLI).

| Tool | Found as | Models offered | Status |
|---|---|---|---|
| Claude Code | `claude`, or the `anthropic.claude-code` extension | default, Fable, Opus, Sonnet, Haiku; effort low to max | tested |
| Codex | `codex`, or the `openai.chatgpt` extension, whichever is newer | your account's model list (`codex debug models`), including models Codex hides from its own picker; effort per model | tested |
| Gemini CLI, Cursor Agent, OpenCode, GitHub Copilot CLI, Aider | `gemini`, `cursor-agent`, `opencode`, `copilot`, `aider` | default, or any model id you type | set up from each tool's documentation, not yet run against the real tool |
| Anything else with a command line | described in `.arena.json` | as you configure it | yours to test |

When both are there, the newer Codex is used: an old `codex` on `PATH` offers only old models, and
the one the VS Code extension carries has your account's newest. The panel says which it took.

A team can be any mix: three different tools, or the same tool three times with different models or
effort levels. Any of them can be the judge. Extensions that have no command line (Copilot Chat,
Cline, Roo Code, Continue, ...) are listed as found but cannot take part: nothing outside such an
extension can hand it a task.

## A run, step by step

| Step | What happens |
|---|---|
| Open | Every agent (and the judge) opens the project. On Linux they all work in the project folder itself: nothing is copied, each one's changes are kept in a layer of its own, and your files are not touched. Elsewhere each gets a private copy outside the workspace. |
| Questions | The judge reads the task and decides whether you must be asked anything first. The run waits for your answer; the answers go to every agent. |
| Propose | All agents work at the same time, without seeing each other. With **look at each other** on, one agent is shown now and then what another is doing, and tells it when it is going off course ([below](#the-agents-looking-at-each-other-while-they-work)). With **wait for a slow agent** set to a limit, the first result is tested as soon as it is in; once one passes every test, the others get that much more time and whoever is not finished by then is left out. |
| Test | The test command runs on every agent's result. Results are recorded per case. |
| Review | Each agent reads the others' diffs, reports and the scoreboard, says what the common solution should keep, and may raise a question only you can decide. |
| Talk it over | The agents talk to each other, one at a time. Each is handed what the others wrote about its work and everything said so far, and answers directly: concedes a point, defends a choice, asks a question. It goes on until nobody has more to add or the messages you allowed are used. Nothing is changed in this step. |
| Questions | The judge answers the agents' questions where the evidence settles them, and puts only the rest to you. |
| Plan | The judge decides whether a common solution is worth writing at all, and who writes it: one of the agents, or the judge itself. Tell it in the prompt or in a message if you want it a certain way ("merge using Claude", "judge, merge it yourself", "do not merge"). The judge is not asked when every review chose the same base, at least one named ideas from the others to add to it, no other candidate passes more tests, and you said nothing since the work began: the author of that base writes it. |
| Common solution | The chosen writer edits the candidates into one solution that takes the best of each. Without a judge: always, by the author of the leading candidate. |
| Vote | The other agents approve it or name exact changes they require. Tests run again. Repeats up to the number of rounds you set. |
| Judging each other | Each agent ranks every finished result, its own included, and says why. When every agent already approved the common result, that is their vote and nobody is asked again. |
| Judge | The judge reads everything, the agents' rankings included, and names the winner. If it picks another than the agents chose, it must say what they got wrong, and the result says so. Without a judge, the agents' ranking decides (a tie goes to the scoreboard). |
| Write-up | Solve mode: the cheapest model writes a commit message and pull-request text for the winner. |
| Branch | Solve mode, git projects: the winner is put on a new branch `arena/...` by itself, as one commit in your name. Your files and your current branch are not touched; nothing is pushed or opened. |

Two modes: **Solve** (agents change code; candidates are patches, scored by your test command) and
**Discuss** (agents answer a question; no files change).

Your files do not change until a result is applied: when you press **Apply to my project** (it asks
first), or by itself if you set that. Applying commits nothing.

### The agents talking to each other

The models hold a real conversation, whichever tools they are: Claude reads what Codex said and
answers it, Codex reads that answer and replies. It happens while they work and after the reviews.

**While they work, as colleagues in one room do** (on by default with two or more agents). Every
agent has two more tools, `say` and `listen`, and is asked to use them: say how it reads the task
and what it plans, split the work or agree to try different approaches, warn about a trap or a
misleading test, ask when it is stuck, disagree with a reason. Nobody waits for a turn.

- A message to a Claude agent reaches it inside its step at once, between two of its actions, and
  it answers with `say` and goes on. Codex hears it the next time it calls `listen`, or in the
  answer to its own next `say`.
- An agent that has finished while another still works is not out of the conversation: what is
  said to it then reaches it in a short turn of its own session, a few seconds after the last
  message. It answers with `say`, and if what it heard means its result has to change, it reworks
  it, as for a message from you.
- A follow-up given to one agent alone still has the others on the line. The working agent can
  call a teammate in with `say` (for a second view, or because you asked for it), and so can the
  judge when you ask it to have them discuss. So can you: **Call … in to talk** under the agents, or
  any message you send to an agent marked "Not needed this time". The called-in agent reads the work so far, answers
  with `say` and talks it through. It changes no files: the result stays the working agent's.
- Each still builds its own result in its own folder; talking is how the results get better, and
  the reviews and the vote at the end work as before.
- A message costs a few lines of the agent's context, not a turn.
- **What the agents said while they worked** shows the conversation as it happens, and each
  message is also in the lane of the agent that said it.

Off: **⚙ Options → Talk while working**, `"liveTalk": false`, `--no-talk`.

**After the reviews, in every run with two or more agents.**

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

If you want it shorter, **Settings → Do the agents talk to each other?** also offers a few messages
each, one each, or none; in the config file that is `"discussion": "unlimited"` (the default), a
number of messages per agent, or `0`; on the command line `--discuss n`.

**Whenever you ask for it: a discussion on a topic of yours.**

Under a finished run, switch on **💬 Discuss** next to Send and write what they should talk about
("argue about whether to cache this", "Codex, challenge Claude's approach"). A follow-up that plainly
asks for a discussion becomes one even with Discuss off, because the judge reads it that way.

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
  instruction shown under the button. **Keep talking** carries the discussion on with what you say
  next.

Without a judge the agents still talk; nobody moderates or sums up.

**You take part in both.** A message you send while they talk goes into the conversation as a turn:
nobody redoes anything, the next speaker reads it, and an agent you address answers next. What you
say there also counts for the steps that follow.

On screen it is one conversation with each agent's name and colour, who a message is put to, and who
is writing now. After the reviews it is called **The agents talked it over** and is folded once the
run has ended; a discussion you started stays open.

**What stops a conversation that never settles.** With a judge in the team, the judge: it is told
to close a conversation that repeats itself. With no judge nobody is watching, so there a
conversation stops after 40 messages at the latest. If you want a stop of your own in every case,
set `"talkLimit"` in the config file to a number of messages; a discussion stopped that way has a
**Let them go on** button.

Each message is one agent turn, and the judge takes one turn for every four messages or so, plus
one for the summary of a discussion you started. With no limit, a hard question can cost many
turns: that is the point of it, and **Wrap up the discussion** or **Stop** ends it whenever you
want.

### The agents looking at each other while they work

On by default with two or more agents: an agent that has misread the task is caught after three
minutes rather than thirty. Turn it off when you want the results fully independent, with nobody
seeing another's work before every result is finished: **Options → Look at each other while
working**, at any time, also while they work; `"watch": "off"` in the config file, or `--no-watch`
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
  is another agent's view and not an instruction: it checks the point and may reject it. Claude Code
  reads a remark this way. Codex and custom agents take no message while they work, so they read
  it when their step ends: either they say why their result stands, or they change it and give a
  new one.
- **The results stay independent.** A look is a turn beside the looker's own work, in a session
  and a folder of its own. Nothing it sees there reaches its own result, and nothing of it shows
  in its lane. Only the remark crosses over.
- **Where you see it.** **The agents are looking at each other's work** on the run's page lists
  every remark with the answer under it, and how many looks there were. The remark is also in the
  lane of the agent it was put to.
- **What it costs.** One short turn per look, for the agent that looks: it shows under **Models
  and cost** as "Looking at what the others are doing". A seat on Auto uses its cheap model for it
  (`"routing": { "watch": "balanced" }` changes that). An agent that has done nothing new since it
  was last looked at is skipped. A remark that reaches Codex or a custom agent at the end of its
  step costs that agent one more turn.

A look sees what the tool gives out of the thinking: a summary for Claude, a line per reasoning
step for Codex, nothing for a custom agent that prints none. An agent that has finished its result
is not looked at any more; the review that follows covers it.

### When a result is picked: Approve, Auto or Manual

**Settings → When a result is picked** says what happens at the end of a run that changes code.

| Setting | What happens |
|---|---|
| **Approve** (default) | The judge picks a result. It goes into your project when you press **Apply to my project**, in the panel or on the notification. |
| **Auto** | The judge's pick is applied to your project as soon as the run ends. If it does not fit any more, it is left for you to apply. |
| **Manual** | Nobody picks. The run ends with every result listed, and **Use this one** makes one the result of the run, puts it on its branch and applies it (you are asked first). |

An applied result has an **Undo** button that takes its changes out of your project again. Only one
result of a run can be in the project at a time. Applying never commits anything. In a config file
the setting is `"apply": "approve" | "auto" | "manual"`.

### One folder for everyone, changes kept apart

On Linux the agents do not get copies of the project. Each one works in the project folder itself,
at its usual path, through a view of its own: the project underneath, read-only, and on top of it a
private layer that holds only the files that agent changed, added or deleted.

- **Starting takes no time and no disk.** A project of 8 GB (models, a nested `node_modules`, a
  virtual environment) opens for three agents in about a tenth of a second and 100 KB. Copying it
  took 8 minutes and 12 GB.
- **Everything is there.** Dependencies, virtual environments, local data and the files git ignores
  are in the view as they are in the project, at the same paths. What was installed for the project
  works for the agents and for the test command; `sandbox.link` is not needed.
- **Your files are never written.** What an agent changes exists only in its layer until you apply
  a result. The other agents do not see it, and neither does your editor.
- **Long jobs keep running.** A training run or a server an agent starts detached (`setsid nohup
  … &`) goes on after the agent's turn ends, as it would in your own terminal, and keeps writing
  into that agent's view. The agent is told how to start one and reports its process id and log.
- **A result is exactly what the agent touched,** compared with what the project had: changed, new
  and deleted files, tracked by git or not. Files git ignores are left out, as with copies.

The view is made with bubblewrap (the `bwrap` command, present on most Linux desktops; no root
needed). Before a run the extension tries it on the project: one change made inside a view must not
reach the project. If that fails, or `bwrap` is missing, every agent gets a copy instead and the
run's log says why. Copies are also used:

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
- There is no folder to open for an agent: **Changes** shows everything it did.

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

### Copies and the result branch

In a git project a copy has its own small repository built on your history: it borrows your
repository's stored objects and starts from the commit you are on, with whatever you have not
committed on top. It has no remote, and it is not a worktree or a branch of your project, so an
agent cannot push or move anything of yours from it. A plain copy with its own history is used for
a folder that is not a git repository, a folder inside a larger repository, and repositories with
submodules or a sparse or partial checkout.

While the agents work your repository is only read. When the run ends, the winner is saved on a new
branch named after its commit message (`arena/fix-median-for-even-lists`; a number is added when the
name is taken). It is one commit, in your name, on the commit you were on when the run began, with
the write-up's commit message. Nothing is checked out, so your files and your current branch stay as
they are; switch to the branch, or apply the result to your files, when you want it.

When the result changes a file you had edited and not committed, the branch gets two commits: first
"Work in progress when the agents started" with everything that was uncommitted then, and the
result on top. The panel says so. Git will then ask you to commit or stash those files before you
switch.

The branch is not made for the three kinds of project above, in Discuss mode, or when you turn it
off (**Settings → Save the result on a new branch**, `"branch": false`, `--no-branch`).

## Use it in VS Code

1. Open a folder. Click the Agent Arena button at the top right of the editor, the icon in the
   activity bar, or run **Agent Arena: New Run**.
2. Write what you want done, or ask a question. The agents that will work on it are the chips
   under the box: click one to change its model, **+ Agent** to add one, the **Judge** chip to
   change or drop the judge.
3. Press **Start** (Enter; Shift+Enter for a new line). If the judge has questions, they open in a
   dialog in place of the message box, one question at a time, and the status bar says the run
   needs your answer. Use ↑↓ and Enter, or press a choice's number; the last row takes an answer in
   your own words. Esc leaves a question to the agents. Once the last one is answered, the answers
   go.
4. When the run ends, the result is at the top in plain words: read it, press **See the changes**,
   then **Apply to my project**. A question gets its answer there instead.

**Options**, under the box on the start screen and behind **⚙ Options** along the bottom of the
message box under a run, are radio buttons you can change at any time, also while the agents work: whether they may ask you
questions, whether they talk it over and for how long, whether they look at each other while they
work, how long a slow agent is waited for, whether they judge each other's results, subagents, what happens when a result is picked, the
commit message and PR text, and the result branch. Under a run, a change counts for the rest of
that run from the next point it is used (a discussion already going keeps its length), and for what
you send next. **Settings** holds what is fixed once a task starts: whether the agents may change
code, a command that checks every result, what they may use, and under **Advanced** how results
are combined and how strong a model each step gets.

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

**📎 Attach** in the box adds to the task: files (code, documents, images), a folder, the file open
in the editor, or the text selected in it. You can also paste a picture into the box, or hold Shift
and drop files on it. What is attached shows as chips above the team; × removes one.

Every agent finds the attachments in its own copy, and the task names them. A file of the project
is named by its path. Anything else (a file from outside the project, an ignored file, a pasted
picture) is copied into `.arena/attachments/` of each copy, which is never part of an agent's
changes (with a shared folder: one copy for all, outside the project). Something over 200 MB is
not copied; the agents read it where it is.

### Models

Click an agent's chip to pick its tool, its model, and how hard it thinks.

- **Default** (what an agent starts with): no model is passed, so the agent runs as it does when
  you run it yourself, with the model and effort set in the tool. The choice names that model
  ("your Claude setting, opus").
- **Auto** (what the judge starts with): the seat changes model with the step. Each step
  asks for a strength and the seat answers with its own model of that strength.

  | Step | Strength |
  |---|---|
  | Researching and solving, writing the common solution, judging | strong |
  | Deciding what to ask you, reviewing, deciding on the merge, voting | balanced |
  | Commit message and PR text, looking at what the others are doing | cheap |

  | Tool | strong | balanced | cheap |
  |---|---|---|---|
  | Claude Code | Fable, high effort | Sonnet, medium effort | Haiku, low effort |
  | Codex | its model at high effort | at medium effort | at low effort |

  Codex changes effort and not model because its catalog does not say which of several models is the
  stronger or the cheaper. **Settings → Advanced** changes which strength a step gets. **Models and cost**
  under a run's details shows which model did which steps, with turns, tokens and cost.
- **A named model** (Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5, the Codex models of your account):
  the seat keeps it for the whole run, with the thinking effort you pick. Claude Code takes a family
  name and runs that family's newest model.
- Where the tool's own setting is known not to work for your account (a Codex default that a
  ChatGPT login cannot use), **Default** is greyed out and a working model is used.
- **Another model**: type the exact name of one that is not in the list.

If the account refuses a model in the middle of a run, the agent switches to a model of the same
tool that works, says so, and the step goes on. When Fable's limit is reached, Opus stands in at the
same effort. A limit is remembered until it resets (in `~/.agent-arena/limits.json`), so later runs
start on the stand-in and say so once, instead of failing their first turn on it. A refused model never fails an agent on its own.

A seat on Auto starts a new session when the model changes, so a step never depends on what another
model remembered: every step is given everything it needs.

### Watching a run

- One sentence at the top says what is happening now, with the steps done so far.
- **Agents** opens **Side by side**: every agent in its own column, with everything it thinks, does
  and says as it happens. **List** has one row per agent (what it is doing, the last thing it
  thought or did, what it has produced; click a row for the rest). **Timeline** shows everything
  from every agent in the order it happened. The view you pick is kept.
- **The agents talked it over** is what they said to each other after reviewing, as one
  conversation; a discussion you started is shown the same way, with what came of it under it.
- **The agents are looking at each other's work**, when that is turned on, is what one agent said
  about another's work in progress, with the answer under it.
- **⚙ Settings**, at the top right, holds the rest and keeps it off the page until you want it: how
  the run was set up, the scores, each result, the reviews and votes, and the models used with
  their cost. On the start screen the same button opens the settings for the next run.
- Thinking appears as soon as the tool reports it. Claude gives a summary of its thinking; Codex
  gives a short summary line per reasoning step. Long thinking is cut to a few lines; click it for
  the rest. A custom agent shows thinking only if its command prints it as ordinary output.
- **History is per project.** The runs list shows the runs of the open folder only, kept in
  `~/.agent-arena/projects/` under the folder's path, as Claude Code keeps its sessions. It is the
  same however the folder is opened, and runs started from the CLI in that folder are in it too.
  Runs an earlier version kept in VS Code's own storage move there the first time the folder is
  opened.

### Saying something while they work

The box at the bottom of a run is for talking to the team while it works. Nothing stops for it.

What you say and what comes back is shown under the agents, right above that box, as **You and the
team**, in a window of its own that scrolls inside itself and stays on the newest message unless you
scroll up in it. The box you write in stays fixed at the bottom of the window: Enter sends,
Shift+Enter starts a new line, and along its bottom edge are 📎, who the message is for, and
**⚙ Options**. **Hide** folds the conversation to its title.

**To the judge** (where the box points when there is a judge): the judge answers right away, beside
the agents' work. Before it answers it is shown what every agent is doing: its current step, the
last things it did, the files it has written so far and where to read them, and its result if it
has one. You do not have to word things well. "whats codex doing, is everything getting fixed??" is
enough: the judge works out what you are after, answers you, and where an agent has to do or tell
something it writes that for the agent itself, as a complete instruction or question. What it puts
to an agent is shown under its answer, and so is that agent's reply. Through the judge you can
change what the agents do, ask what they found, close their conversation, or stop the run.

**Making the agents compare notes.** "Ask them to discuss it", "did they agree?", "what does Codex
say to that?": the agents cannot write to each other while each builds its own result, so the judge
runs the exchange. It asks each for its view, is shown the answers as soon as they are in, gives
each one what the other said and asks for a reply, and goes on like that until they agree or it is
clear where they differ. Every round is in the conversation: what the judge told you, what it put to
whom, and what came back. When it is settled the judge says so and, where their work has to change,
tells them. Nobody stops working for it.

**To one agent:** it answers you itself. An agent with nothing to do answers at once. One in the
middle of a step:

- **Claude** is handed the message inside the step. It reads it as soon as the command it is running
  ends, answers in a message of its own, and goes on with its work, taking an instruction in from
  there. A step of half an hour no longer means half an hour without an answer; a single command of
  half an hour still does, because a message is read between two commands.
- **Codex and other tools** cannot be given anything while a step runs. They take the message into
  the step when it ends (in the same session, redoing what the message changes) and answer then.

The box says which it will be, and the judge knows it too and tells you when an answer will take a
while.

**An agent that has already finished its result** is not past changing it. While the others are
still on theirs, what reaches it can still change its result: it says in its answer whether the
result has to change, and if so it takes it up again at once and the result is recorded anew. A
result that already does what you asked is left alone, and so is one you only asked a question
about. If the rework fails, the earlier result stands. Once every agent has finished and the results
go to testing and review, a message no longer changes them; the later steps and the judge carry it.

**To everyone:** every agent takes it in as above, and the judge answers you. Without a judge each
agent answers.

Every later step, and the judge's decision, carry what you said. A question the judge puts to an
agent is only answered; it changes nobody's work. While the agents are talking to each other, a
message to them is a turn of their conversation instead, and nobody redoes anything.

An answer is a turn of its own: it resumes the agent's session, changes no files, and leaves the
agent's work where it was. A run does not close while an answer is still owed.

After the run the same box takes a follow-up, and the conversation stays on screen: what you asked
before and what came of it are above, and a click on an earlier result opens it. The follow-up goes
to the same team with the same settings, and it is told everything asked, said and decided so far.

With a judge, the judge reads the follow-up first, alone, and decides how much work it needs:

| The follow-up is | What happens |
|---|---|
| A question ("where is my PDF?", "why this way?") | The judge answers it itself. No other agent runs and no other copy is made. |
| A small or clear change | The judge gives it to one agent, usually the author of the result. The others sit it out. |
| A new piece of work | Everyone works on it, as in a first run. |
| Something to discuss ("argue about…", "what do you each think of…") | The agents talk it over with each other and the judge sums it up. Nothing is built. |

That is what **The judge decides**, the first choice of the picker beside the box, does. You can
also send the follow-up to someone by name: **the judge** answers it itself unless files have to
change; **Everyone** has every agent work on it; **one agent** has that agent alone work on it,
with no copy made for the others. Then nobody is asked who takes it.

A first task is read the same way. "Have a discussion about how to make this run in the browser"
starts a discussion at once: the agents talk in turns, checking the project as they go, and the
judge sums it up. Without that, each agent would first build a result of its own and only then
talk. This needs a judge and at least two agents.

Without a judge every agent works on it. **💬 Discuss** next to Send makes it a discussion whatever
the judge would have decided (see "The agents talking to each other"). **Change agents or models** under the box takes the follow-up
to the start screen instead, where you can pick another team or other settings.

While a run goes on, **Model ▾** on an agent's card (and on the judge's) picks another model and
how hard it thinks. The agent uses it from its next step; a step already running finishes on the
model it started with. The next message in the conversation starts on the new model too.

- **Another model of the same tool** keeps the conversation: the agent's session goes on, on the new
  model.
- **Another tool** (Codex in Claude's seat, or back): pick it in the menu's top row, then its model.
  It takes the seat over in the same folder, so the work so far stays. A conversation cannot move
  between tools, so it starts its own, and its first step opens with a handover: who had the seat,
  its last reply, and the path of its whole transcript to read.

The 📎 in that box attaches to the message, the same ways as on the start screen (files, a folder,
the open file, the selected text, a pasted picture, files dropped with Shift held). The files are put
in every copy before any agent is told about the message, and the message names them. A follow-up
keeps everything the earlier run was given, on its task and on its messages, and takes what you add
now; the start screen says how many came from before.

### Tasks side by side

Each Agent Arena tab has a run of its own. **＋ New tab** in a run's top bar (or **Agent Arena: New
Tab** in the Command Palette, or the window icon on the Runs list) opens another tab with the start
screen, and a task started there runs beside the first: its own agents, conversation and **Stop**.
**← New task** under a run that is going opens the new task in a tab of its own, so the run stays on
screen. Each tab is titled with its task; the status bar counts the runs going and says when one
of them needs your answer, and a click on it opens that tab. A tab closed while its run goes on
comes back with its run when you open Agent Arena again. Runs side by side cost what they would
one after the other, at the same time.

Every run is kept: the prompt, your answers and messages, each agent's whole transcript, every
candidate, review, vote and the verdict. **Recent** on the start screen and the Runs list in the
side bar reopen any of them.

## What the agents may use

| Setting | Claude Code | Codex |
|---|---|---|
| Everything they normally have (default) | Auto permission mode: all tools, your MCP servers, skills, browser and web, each action checked by Claude Code's own safety classifier | Full access, as with `--yolo`: the whole machine (GPUs, data, caches, network), your MCP servers, no approval prompts |
| Everything, no checks | Everything, with no safety check (`bypassPermissions`, as with `--dangerously-skip-permissions`): commands that reach outside the project run too, such as restarting a service or starting a server | The same as Everything |
| Files and shell in their copy only | Edits auto-accepted in the copy, shell allowed, no MCP tools | Its sandbox with writes limited to its copy, network off |

On Everything, Claude Code's safety check may refuse a command that reaches outside the project
(restarting your workers through `systemd-run --user`, say), and the agent then asks you to do it.
Choose **Everything, no checks** to let it. Your project itself stays protected in their layers or
copies either way. Where no-checks mode is not allowed (an organization policy, running as root),
Claude falls back to auto mode and the run's notes say so. You can change this during a run in
**⚙ Options → What the agents may use**, from each agent's next step; `"access": "unchecked"` in the
config file.

By default an agent works as it does when you run it yourself: the same tools, MCP servers, model,
GPUs and terminal, subagents included, and no time limit on a turn. What differs is only that its
changes to the project go to its own layer or copy until you apply a result.

**Subagents** are allowed by default. A helper runs beside the agent on the seat's own model, so
five of them on the strong model are six sessions at once, and that has used up a plan's 5-hour
limit in ten minutes. For one agent per seat: **⚙ Options → Subagents → No**, `"subagents": false`
in the config file (for every seat, or on one agent), or `--no-subagents`.

**No time limit.** A turn runs until the agent finishes; Stop ends it. `limits.agentTimeoutSec`
sets a limit in seconds (0, the default, is none).

In review, vote and judge turns the agents may not edit files, and anything they change anyway is
discarded. Every prompt tells them not to reach other people or shared systems (messages, tickets,
pull requests, deployments, flags, production data). That is an instruction, not a wall: with full
tools an agent has the same connectors you have.

## Configuration: `.arena.json` in the project root

Optional. Without it, the team is whatever the panel shows. **Agent Arena: Create or Open Config**
writes a sample.

```json
{
  "ask": "always",
  "mode": "solve",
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
node out/cli.js run "Fix the flaky date parsing" --test "npm test" \
    --agents claude:opus:high,claude:sonnet,codex:gpt-5.6-luna --judge claude:fable
node out/cli.js run "Why is startup slow?" --mode discuss --no-judge
node out/cli.js clean
```

Also `--workspace`, `--rounds n`, `--ask never|start|always`, `--config file`, `--apply`, `--quiet`,
`--lead auto|best|judge|<agent id>`, `--route step=strength,...`, `--discuss n`, `--talk` (the
agents discuss the prompt and the judge sums it up; nothing is built), `--watch` (the agents look
at each other while they work; `--watch-every sec` sets how often), `--grace n` (once a result
passes every test, the others get n times as long as it took, then the run goes on without them),
`--no-peer-vote` (the agents do not rank the results at the end), `--no-subagents` (each seat is
one agent), `--no-talk` (no talk while they work), `--no-writeup`,
`--no-branch` and
`--attach file.png,notes/` (files and folders for the agents to read). A seat written
`claude:auto` (the default) changes model with the step; `claude:opus:high` keeps one.
In a terminal the judge's questions are asked on the command line, and a line you type while the
agents work is sent to them (`@agent-id text` for one agent). Run records go to
`~/.agent-arena/projects/<project path>/runs/<run id>/`, the same folder the panel lists for that
project: `state.json`, `patches/`, `tests/`, `transcripts/`, and every prompt and reply in `turns/`.

## What to know before relying on it

- **Cost.** A run is roughly 3 turns per agent, plus one per message when they talk it over (as many
  as they need unless you set a limit), plus one per extra round, plus 2 to 4 judge turns and one
  for every four messages of talk. Each turn is a full agent session. With **look at each other**
  on, add one short turn per working agent every three minutes. The turns after the first carry on
  the agent's own session, so they mostly reread what is already cached. Measured on one task of
  the benchmark in `bench/`: Claude Opus alone used $0.83; an arena of Claude Opus and Codex with a
  Sonnet judge used $2.46 on the Claude side ($1.26 of it Opus building its own solution), plus
  what Codex used.
- **Time.** An arena takes about twice as long as its slowest agent alone: every agent finishes its
  own result first, then the reviews, the talk, the merge and the votes add two to four minutes. In
  the benchmark Claude Opus was the slower agent and Codex waited up to ten minutes for it. Set
  **wait for a slow agent** (`grace`) to stop waiting once a result passes every test, at the price
  of fewer results to compare.
- **When a plan's limit is reached.** A limit of one model ("You've hit your Fable limit") sets that
  model aside until it resets, in this run and the next ones (Opus stands in for Fable): every seat that uses it, the judge included, moves to the
  seat's next model in the same step (a seat on Auto takes its next strength), and the run's notes say
  so once. A seat with a fixed model and nothing to move to stops; the rest carry on. A limit of the
  whole account (5-hour, weekly) stops the step that met it, and nothing more is asked of the seats on
  that account until you make room: log in with another account in that tool (Arena notices the new
  login), or write to the agent. The stopped step then carries on where it was, in the same folder and
  session, with what you wrote. It waits for that while the others still work, or 15 minutes when it
  works alone. What was finished before still counts, and agents on other tools carry on. For the next message, **Change agents or models** under the box picks other models.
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
  Claude adapter retries with the login. The run's notes (under **⚙ Settings**) say so once; nothing
  about it appears in an agent's lane.
- **A message sent mid-run costs turns.** The answer is one turn. An agent that was in the middle of
  a step when an instruction reached it also redoes that step with it, and one that had finished
  takes its result up again if it has to change. A question costs only the answer.
- **The first step stays open for an answer.** When the last agent finishes while the judge or an
  agent is still answering you, testing waits for that answer, because it may change a result.
- **The judge answers at once only while it has nothing else to do,** which is most of a run: the
  agents work, are tested and review each other without it. While it is itself in a step (reading
  the task, deciding, judging) the answer comes when that step ends.
- **An agent in the middle of a step answers when the step ends,** not before. Ask the judge when
  you want to know now what an agent is doing: it can see the agent's activity and files.
- **A run does not survive a window reload.** It is marked stopped; its finished candidates and
  transcripts stay readable. Send a follow-up in its conversation to carry on: after a run that was
  stopped (or failed) before its result, every agent picks up where it was, in the same folder and
  the same session, and is shown what the agents said to each other in it.

## Not built yet

- **Opening the pull request.** The run puts the result on a branch and writes the PR text; pushing
  the branch and opening the PR stay with you.
- **A branch per agent.** Only the winner gets a branch; the other results stay as patches in the run.
- **Choosing across tools by price** (say, one tool for research and another for the write-up).
  Auto picks within each seat's own tool.
- **Extensions without a command line** (Copilot Chat, Cline, ...). They would need an agent loop
  written on VS Code's language-model API.
- **Codex hearing a message mid-step.** A message to Codex waits until it calls `listen` or `say`;
  Claude gets it at once. The judge does not join the talk while the agents work.
- **Interrupting an agent mid-step.** A message waits for the step in progress to end; it does not
  cut it short.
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
