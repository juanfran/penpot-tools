# Penpot versions

Which Penpot versions penpot-tools works with, and what is left to do for each.
The `/new-penpot-version` skill
([`SKILL.md`](../.claude/skills/new-penpot-version/SKILL.md)) reads this first
and updates it last.

- **Oldest supported:** 2.19.5
- **Last reviewed in full:** 2.20.2 (what it lacked is below). The next review compares from here
- **In part:** 2.21.0-RC1

## Reviewed

| Version    | Date       | Checked                                                                                                                   | Not checked                                                                          |
| ---------- | ---------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 2.20.2     | 2026-12-31 | Every live suite that needs no editor, and the upgrade of a file from 2.19.5                                              | The suites that drive the editor                                                     |
| 2.21.0-RC1 | 2026-12-31 | Saving, component overrides and restoring versions adapted; the live suites that need no editor, against its real backend | Its editor and its renderer; its changelog entry by entry; the upgrade of a used one |

## Postponed

Known, and not done yet. A row goes when it is built or no longer makes sense.

| Since  | What                                                                              | What we know                                                                                                                                                                                                                                           |
| ------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2.21.0 | The live suites that drive the editor (`components`, `components-sync`, `layout`) | They cannot run on it yet: its pages load `js/<version>/`, and `penpot:docker dev-frontend` copies the development build to `js/` and `frontendInfo` looks for it there, so they would take the release editor for ours. Read from its source, not run |
| 2.21.0 | Bullet lists in texts                                                             | Stored as `list-style-type` in the paragraph; the editor hides them behind the flag `text-editor-wasm-v1-lists`, off by default in RC1. Not shown by `get_html`, not written; check that a text sent back keeps them                                   |
| 2.21.0 | `content-scale` on layers                                                         | Its scale tool writes it and our `scale` does not, so the result differs. Counted as an override of a copy, not shown when reading                                                                                                                     |
| 2.21.0 | `v221` switches in about 20 files                                                 | They stay while 2.19 and 2.20 are supported; a second format should make them a table first                                                                                                                                                            |
