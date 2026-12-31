# Evals

Failures that agents really had with this project, as repeatable cases. Each
run starts the real Claude Code (`claude -p`, on your own subscription) with
the MCP, AGENTS.md, skills and system prompt of a _variant_, gives it the
request, and checks the stored Penpot file, the repo or the transcript.

On demand only: a run costs subscription usage and takes 15 s to a few minutes.

```bash
pnpm evals --list
pnpm evals --cases tweak-landing --n 3              # the working tree
pnpm evals --domain mcp --variant ref:main --label before
pnpm evals --report before,after                    # two runs side by side
pnpm evals --cases tweak-landing --rescore before   # after correcting a check, without new runs
```

Agents run with every permission inside a sandbox ([`src/sandbox.ts`](src/sandbox.ts),
Linux with `bwrap`): an empty home, their own processes, and nothing writable
but their working directory. No key, login or project of yours is in it.

Needs a logged-in `claude`, and for `mcp` cases the devenv
([docs/development.md](../docs/development.md)): files are made in its
conformance project as `zz-eval-…` and deleted after the run, also when you
stop it with Ctrl-C (`--keep` leaves them, and the working directory, to look
at).

## What to edit

| To change                                            | Edit                                                       |
| ---------------------------------------------------- | ---------------------------------------------------------- |
| MCP instructions, tool texts, answers, guides        | `apps/mcp/src`, `packages/*` in the working tree           |
| AGENTS.md, skills                                    | the working tree, or `variants/<name>/repo/…`              |
| System prompt, the user's CLAUDE.md, MCP environment | `variants/<name>/` ([example](variants/example/README.md)) |
| Model, effort                                        | `--model`, `--effort`                                      |

Then compare with where you started: `--variant ref:HEAD --label before`,
`--label after`, `--report before,after`.

## A case

One file in `cases/mcp` (a user asks for something in Penpot) or `cases/repo`
(an agent develops this repo): [`src/types.ts`](src/types.ts).

- `story`: the failure as it happened, with where it was seen.
- `prompt`: what a user would say. It never names the trap.
- A check with `failure: true` fails when the real failure happens again;
  the report counts it as "failure seen". A new case must show it on the code
  that had the failure before anything is fixed.
- The other checks say that the work was done at all.
- Leave a few cases out while you improve things, and run them at the end: that
  shows the change helps in general and not only these cases.
- Prefer checks on the result (the stored file, `git diff`) over checks on the
  calls: another correct way must pass.

Evidence of each run stays in `.runs/<label>/<case>/<n>/` (`transcript.jsonl`,
`result.json`, `diff.patch`).

Up to 4 runs go at the same time (`--jobs`), and each waits for 5 GB of free
memory: Claude Code, the MCP and its Chromium take up to 3 GB.

A run that a usage limit cut short is left out of the scores. With 3 runs per
case a difference of one run is noise: look at the totals, or raise `--n`.
