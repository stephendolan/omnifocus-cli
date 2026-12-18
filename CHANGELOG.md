# Changelog

## 3.0.0

- Breaking change. Every caller admitted by Cloudflare Access can reach the entire database under the listener's mode. Before upgrading, revoke access for any caller that needs folder restrictions. Per-caller configuration is no longer supported.

## 2.20.0

- The MCP tool `complete_project` marks a project done by ID or unique name and returns the updated project with its completion state.

## 2.19.0

- Task reads, updates and reorder operations resolve exact task IDs without scanning every task. Name matching keeps its existing rules.
- HTTP responses include a `Server-Timing` header with listener, bridge and OmniFocus durations. Tool JSON is unchanged.

## 2.18.0

- `of task list --dropped` includes dropped tasks. `of inbox add` accepts `--complete-with-last-action true` or `false`.
- CLI syntax errors and invalid MCP startup arguments now return JSON with status 400 and `changes: none`. `-c` means `--compact` throughout the CLI. Use `--complete` to finish a task and `--completed` to include completed tasks.
- A failed write checks the final state after all undo attempts. Retrying a completion or drop preserves the original date.
- Project counts and completion rates exclude dropped tasks from remaining work. Task statistics count zero-minute estimates and handle project and tag names such as `constructor` correctly.
- Date validation rejects skipped local times during daylight saving transitions and invalid calendar dates in common non-ISO formats.
- `of perspective update-rules --file -` reads directly from stdin, including pipes from Node child processes.

## 2.16.0

- Read and set Complete with last action on tasks and projects with `completedByChildren` in MCP and `--complete-with-last-action <true|false>` in the CLI.
- Explicit writes to this setting fail for single-action lists.

## 2.15.0

- Create or move tasks under existing tasks in the Inbox or in projects with `--parent` in the CLI and `parent` in MCP.
- Task results include ordered `childTaskIds` alongside `parentTaskId`.
- Task placement verifies the immediate parent and restores the original sibling position if a later reversible write fails.
