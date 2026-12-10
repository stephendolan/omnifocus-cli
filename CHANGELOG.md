# Changelog

## 2.17.0

- `of mcp --scopes <file>` gives each caller Cloudflare Access admits the scope its entry names: the whole database, or read or read-write access to a set of folders. A caller the file does not name is refused with 403.
- A caller limited to folders sees only those folders, the folders and projects beneath them, and those projects' tasks; anything else fails as `not_found`, exactly as a missing object does. It cannot read the Inbox, use perspectives, or create, change, or delete tags, and a task it creates without a destination goes to the Inbox marked with its scope.
- New error code `forbidden` (403, `changes: none`) for a request a scope does not allow on an object the caller can see.
- `--check-scopes` validates a scope file without contacting OmniFocus, and `--scope <name>` serves every request under one entry.
- The listener's startup line names its scoping. A listener with Access logs each principal's first request and every refusal, and every call from a caller limited to folders, including calls refused before any tool runs.

## 2.16.0

- Read and set Complete with last action on tasks and projects with `completedByChildren` in MCP and `--complete-with-last-action <true|false>` in the CLI.
- Explicit writes to this setting fail for single-action lists.

## 2.15.0

- Create or move tasks under existing tasks in the Inbox or in projects with `--parent` in the CLI and `parent` in MCP.
- Task results include ordered `childTaskIds` alongside `parentTaskId`.
- Task placement verifies the immediate parent and restores the original sibling position if a later reversible write fails.
