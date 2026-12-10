# Changelog

## 2.16.0

- Read and set Complete with last action on tasks and projects with `completedByChildren` in MCP and `--complete-with-last-action <true|false>` in the CLI.
- Explicit writes to this setting fail for single-action lists.

## 2.15.0

- Create or move tasks under existing tasks in the Inbox or in projects with `--parent` in the CLI and `parent` in MCP.
- Task results include ordered `childTaskIds` alongside `parentTaskId`.
- Task placement verifies the immediate parent and restores the original sibling position if a later reversible write fails.
