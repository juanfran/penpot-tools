# Penpot versions

Which Penpot versions penpot-tools works with, and what is left to do for each.
The `/new-penpot-version` skill
([`SKILL.md`](../.claude/skills/new-penpot-version/SKILL.md)) reads this first
and updates it last.

- **Oldest supported:** 2.19.5
- **Last reviewed in full:** 2.20.2. The next review compares from here
- **In part:** 2.21.0-RC1

## Reviewed

| Version    | Date       | Checked                                                                                                  | Not checked                                            |
| ---------- | ---------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 2.20.2     | 2026-12-31 | Every live suite, those that drive the editor included; the upgrade of a file from 2.19.5                | —                                                      |
| 2.21.0-RC1 | 2026-12-31 | Its changelog; every live suite, those that drive the editor included; the upgrade of a file from 2.20.2 | The release itself: run the skill again when it is out |

## Postponed

Known, and not done yet. A row goes when it is built or no longer makes sense.

| Since  | What                                                    | What we know                                                                                                                                                                                                                           |
| ------ | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.21.0 | `v221` switches in about 25 files                       | They stay while 2.19 and 2.20 are supported; a second format should make them a table first                                                                                                                                            |
| 2.21.0 | update-main of a copy that overrides its size           | 2.21 also fixes the main's fill / hug sizing on that axis (`pushed-size-sizing`); ours pushes the size alone, so the main's layout sizes it again. A resize in the editor or ours fixes the copy's sizing already, so the case is rare |
| 2.21.0 | One layer edited in a copy's group that a layout places | 2.21 makes the geometry of every layer in that group an override (`author-laid-group-arrangement`), since the layout moves the group back; ours only the layer edited                                                                  |
