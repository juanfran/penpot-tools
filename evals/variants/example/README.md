# A variant

A folder here is an environment to compare with `current`. Every file is optional:

| File               | What it changes                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `base`             | The tree under it: `current` (default) or `ref:<git ref>`                                   |
| `system-prompt.md` | Added to Claude Code's system prompt                                                        |
| `user-CLAUDE.md`   | CLAUDE.md of the folder a user designs from (MCP cases)                                     |
| `repo/**`          | Laid over the repo (repo cases): `repo/AGENTS.md`, `repo/.claude/skills/local-ci/SKILL.md`… |
| `mcp-env.json`     | Environment variables of the MCP                                                            |

The MCP's own texts (instructions, tool descriptions, guides) are code in
`apps/mcp/src`: edit them in the working tree and run `current` against
`ref:HEAD`.

```bash
pnpm evals --variant example --cases tweak-landing
```
