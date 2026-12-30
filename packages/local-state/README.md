# @penpot-tools/local-state

The Penpot login and selection kept on this computer, for the apps that share
them: the viewer (login and what is open) and the MCP (its connect page, and
every call).

- `state-file.ts`: `~/.config/penpot-tools/state.json`: its shape,
  `updateStateFile` (read, change, write, in order) and `withLogin`.
- `private-file.ts`: files only their owner can read (0600 in a 0700 folder,
  written whole).
- `login.ts`: `checkLogin`, a token tried against an instance before it is
  saved.
- `instance.ts` (also `@penpot-tools/local-state/instance`, for browsers):
  the address a user typed → the instance's base URL.
