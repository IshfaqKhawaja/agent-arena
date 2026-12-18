# Agent Arena benchmark

Does having several agents review each other and converge on one result beat a single agent? This
benchmark measures it on coding tasks with hidden tests, through the Agent Arena CLI exactly as a
user would run it.

## What is measured

Every task is run under every **condition** (see `conditions.json`):

| Condition | What runs |
|---|---|
| `claude` | Claude Code alone (Opus, high effort), no judge |
| `codex` | Codex alone (GPT-5.6-Luna, medium effort), no judge |
| `arena` | Both, with Claude Sonnet as judge: they build, are scored, review each other, talk it over and converge on one result |

The agents see the task and its **visible tests** (the main path only) and may run them. The result
each run picks is then applied to a clean copy of the project and graded on the task's **hidden
tests**, which check every rule the task states. A task counts as **solved** when every hidden test
passes. For each run the benchmark also records the share of hidden tests passed, the cost the
agents report (at API prices; on a subscription login it counts against the plan instead), tokens
and time.

The report adds **best single agent per task, picked afterwards**: the task counts as solved if
either single agent solved it. No real run can pick that way; it is the bar the arena has to reach
to beat "just try both and keep the one that works".

VS Code's own Compare Models has no command line, so it is not a condition here.

## Tasks

`tasks/<id>/` holds:

- `task.json`: title, language, category, difficulty, the prompt the agents get, the visible test
  command and the grading command (with their output format).
- `repo/`: the starting project.
- `hidden/`: the grading tests. They are copied into `bench_hidden/` only after the run, for grading.
- `solution/`: a reference solution, laid over `repo/`. Used only to prove the task can be solved.

Every rule a hidden test checks is stated in the prompt. Tasks are meant to be hard enough that a
strong agent sometimes misses one: each `hard` task was checked not to be fully solved by Claude
Haiku in one try. The two `easy` tasks are solved by Haiku; they show what the arena costs when one
agent is enough.

## Running it

```
npm run build
node bench/validate.mjs                 # every task: starting project fails, reference passes
node bench/run.mjs --dry                # what would run
node bench/run.mjs                      # everything; results in bench/results/<time>/
node bench/report.mjs bench/results/<time>
```

Options for `run.mjs`: `--tasks a,b`, `--conditions claude,arena`, `--repeat n` (agents are not
deterministic: 2 or 3 repeats make the comparison much more trustworthy), `--out <dir>` (an
interrupted benchmark resumes there: finished runs are skipped), `--timeout-min n` (per run,
default 90), `--conditions-file <file>` (other models or settings).

Runs go one after another: running conditions side by side would let them compete for the same
plan limits. A full pass is long, since the arena condition takes several times as long as one
agent, and it spends real usage, which on a subscription comes out of the plan's limits. Start
with a pilot of a few tasks, read its cost per run in the report, and decide from that:
`--tasks js-semver-range,py-dep-resolver,js-orders-bugs`.
