# OmniFocus CLI

[![npm version](https://img.shields.io/npm/v/@stephendolan/omnifocus-cli.svg)](https://www.npmjs.com/package/@stephendolan/omnifocus-cli)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

A command-line interface for OmniFocus on macOS.

## Installation

```bash
bun install -g @stephendolan/omnifocus-cli
```

Requires Node.js 22.12 or later and macOS with OmniFocus installed. `npm install -g`
works as well; the CLI runs under Node whichever tool installs it.

## Quick Start

```bash
of inbox count                              # Check inbox
of task list --flagged                      # Flagged tasks
of task create "Buy groceries"              # Quick capture
of task update "Buy groceries" --complete   # Mark done
```

## Commands

### Tasks

```bash
of task list                        # List active tasks
of task list --flagged              # Flagged tasks that are not blocked
of task list --project "Work"       # Filter by project ID or unique name
of task list --tag "urgent"         # Filter by tag ID, name, or path
of task list --completed            # Include completed
of task list --dropped              # Include dropped
of task list --completed --dropped  # Include both

of task create "Name" [options]
  --project <name>                  # Assign to project
  --parent <idOrName>               # Create under an existing task
  --tag <tags...>                   # Add tags
  --due <YYYY-MM-DD>                # Set due date
  --defer <YYYY-MM-DD>              # Set defer date
  --planned <YYYY-MM-DD>            # Set planned date
  --flagged                         # Flag the task
  --complete-with-last-action <true|false>
  --estimate <minutes>              # Time estimate, in whole minutes
  --note <text>                     # Add note

of task update <name|id> [options]
  --complete / --incomplete         # Mark completed/incomplete
  --drop / --undrop                 # Mark dropped/restore to active
  --flag / --unflag                 # Toggle flag
  --complete-with-last-action <true|false>
  --name <new-name>                 # Rename
  --parent <idOrName>               # Move under an existing task
  --project <idOrName>              # Move to a project, or use "" for the Inbox
  --before <task-id> / --after <task-id>  # Reorder among siblings
  --tag <tags...>                   # Replace tags
  --due / --defer / --planned       # Set a date, or use "" to clear it
  --estimate <minutes>              # Set a nonnegative whole number of minutes
  --note <text>                     # Replace the note

of task view <name|id>              # View details
of task delete <name|id>            # Delete task
```

### Projects

```bash
of project list                     # List active and on-hold projects in active folders or at the root
of project list --folder "Work"     # Filter by folder ID or name
of project list --status "on hold"  # Filter by status
of project list --dropped           # Include finished projects and projects in dropped folders
of project list --status dropped    # Only dropped projects

of project create "Name" [options]
  --folder <name>                   # Assign to folder
  --tag <tags...>                   # Add tags
  --sequential                      # Sequential project
  --type <type>                     # parallel, sequential, or single-action
  --status <status>                 # active, "on hold", dropped, or done
  --complete-with-last-action <true|false>
  --note <text>                     # Add note

of project view <name|id>           # View details
of project update <name|id> [options]
  --name <new-name>                 # Rename
  --complete / --incomplete         # Set status to done or active
  --folder <idOrName>               # Move to a folder, or use "" for the library root
  --before <idOrName> / --after <idOrName>  # Reorder among siblings
  --tag <tags...>                   # Replace tags
  --sequential / --parallel         # Change execution order
  --type / --status / --note / --complete-with-last-action  # Same values as create
of project delete <name|id>         # Delete project
```

### Tags

```bash
of tag list                         # All tags with counts
of tag list --unused-days 30        # Stale tags
of tag list --sort usage            # Most used first
of tag list --sort activity         # Most recent first
of tag list --active-only           # Only count incomplete tasks

of tag stats                        # Usage statistics

of tag create "Name"                # Create tag
of tag create "Child" --parent "Parent"  # Nested tag

of tag view <name|path|id>          # View details
of tag update <name> --name "New"   # Rename
of tag update <name> --status "on hold"  # Put on hold
of tag update <name> --parent ""    # Move to the tag root
of tag delete <name>                # Delete tag
```

### Inbox

```bash
of inbox list                       # List remaining inbox tasks and subtasks
of inbox count                      # Count remaining inbox tasks
of inbox add "Task name"            # Add task to inbox
of task create "Child" --parent "Inbox group"
of task update "Existing capture" --parent "Inbox group"
```

`inbox add` accepts the same options as `task create`, including
`--complete-with-last-action`, except for `--project` and `--parent`.

### Perspectives

```bash
of perspective list                 # List all perspectives
of perspective view "Forecast"      # View tasks in perspective
of perspective get-rules "Example"  # Read a custom perspective's rule archive
of perspective update-rules "Example" --file definition.json # Replace its rule archive
```

`get_perspective_rules` accepts `{"idOrName":"Example"}`. Its result is
`{"id":"PERSPECTIVE_ID","name":"Example","definition":{...}}`.
`update_perspective_rules` accepts `{"idOrName":"PERSPECTIVE_ID","definition":{...}}`
and returns the same shape. Use the returned stable identifier when names are
ambiguous. Built-in perspectives return an error.

A complete definition is structured JSON, for example:

```json
{
  "archivedFilterRules": [
    {"actionAvailability":"available"},
    {"aggregateType":"none","aggregateRules":[{"actionIsProject":true}]}
  ],
  "archivedTopLevelFilterAggregation":"all"
}
```

Top-level aggregation accepts `all`, `any`, `none`, or `null`; nested groups
require `aggregateType` (`all`, `any`, `none`) and an `aggregateRules` array.
Rule objects must be nonempty. Unknown rule fields survive round trips; the JSON
key `__proto__` is rejected because the validator would discard it. Updates
replace the entire archive, validate structure before contacting OmniFocus, and
restore the original archive on setter errors or readback mismatch. Recovery
failures are reported explicitly. An empty rule array clears all filters.

To write a read result back, extract `.definition` into `definition.json` with
`jq '.definition' perspective.json`; `--file -` accepts a definition on stdin.
Reading is available in read-only mode; updating requires full mode. Both operate
without switching windows. The Omni Automation archive contains filters and
aggregation; grouping, sorting, and layout are separate export-plist settings
with no setters in this API and are preserved. Creating a perspective shell
requires the app. See [perspective rule operations](docs/mcp-operations.md#perspective-rule-archives)
for fidelity checks and failure boundaries.

### Folders

```bash
of folder list                      # List active folders and their nested children
of folder list --dropped            # Include dropped
of folder view "Work"               # View folder details
of folder create "Work"             # Create or reuse a folder at the library root
of folder create "Later" --parent "Work"
of folder delete "Later"            # Delete an empty folder
```

`folder create` matches exact names among direct children of the selected parent,
including dropped folders. Omit `--parent` for the library root. Both the CLI
option and the full-mode MCP tool `create_folder({ name, parent? })` accept a
parent folder ID or exact unique name. The result includes the folder fields and
`alreadyExisted`, which is true when the call reused a folder. Use `list_folders`
or `of folder list` to read back the tree.

### Statistics

```bash
of task stats                       # Task statistics
of project stats                    # Project statistics
of tag stats                        # Tag statistics
```

`task stats` includes project root tasks. `avgEstimatedMinutes` includes
zero-minute estimates and skips tasks with no estimate (`null`).

`project stats` counts tasks inside each remaining project, excluding the
project root. Dropped tasks count toward project size, but
they don't count as remaining or completed. A project with one open task, one
completed task, and one dropped task has `taskCount: 3`, `remainingCount: 1`,
and a completion rate of 50%. `avgCompletionRate` averages those percentages
across projects with at least one remaining or completed task.

### Other

```bash
of search "query"                   # Search tasks
```

### Automation consent

```bash
of doctor                           # Check consent without prompting or sending an Apple event
```

The doctor reports `status: "granted"`, `osStatus: 0`, `execPath`, `target`, and
`promptRequested: false` when allowed. Consent failures return a JSON `error`
with `name` (`automation_consent_required` for -1744 or `automation_denied` for
-1743), `statusCode: 403`, `osStatus`, and `execPath`, and exit with code 1.
Every OmniFocus operation runs the same non-prompting preflight before sending
an Apple event. MCP tools return the same typed JSON with `isError: true`. See
[Errors](#errors) for every other failure.

`of doctor --request-consent` explicitly allows a macOS consent prompt. Use it
only during attended setup in the intended client context. Agent contexts must
never use that flag or probe OmniFocus directly: macOS can attribute child
processes to an unapproved ancestor, and a queued consent dialog can block all
OmniFocus scripting. Route live reads through an approved localhost MCP listener.
The diagnostic `execPath` identifies the CLI runtime; TCC may attribute the call
to an ancestor instead. See [MCP operations](docs/mcp-operations.md).

### MCP Server

Run as an MCP server for AI agent integration:

```bash
of mcp                              # stdio, for agents on this Mac
of mcp --http                       # Streamable HTTP at http://127.0.0.1:3939/mcp
of mcp --http 4000                  # Same, on another port
```

For repeated calls, keep one initialized MCP client and its HTTP connection
open. Send each JSON-RPC message in its own POST. A fresh connection through
an HTTPS proxy can cost more than the tool itself. Measure fresh and reused
connections separately, using `search_tools` as a control that stays inside
the listener. Compare the control with real calls during the same interval
because OmniFocus execution time varies.

Whole-database HTTP responses include `Server-Timing` durations in milliseconds.
`total` runs from request headers to response headers. It includes origin
authentication and authorization (`access`), script composition through result
decoding (`bridge`), and the remaining request handling (`mcp`). When OmniFocus
returns a timed result, `omni` measures the operation inside the app, including
opening its scope and verifying writes. It is part of `bridge`. The difference
includes process startup, preflight, Apple event delivery, queuing and
serialization. When one POST runs multiple bridge calls, their execution can
overlap. Only `access` and `total` are reported for that request.
The listener cannot measure the proxy, Cloudflare edge or tunnel.
Use client timings for those costs.

The initialize response advertises an original purple checkmark icon as embedded
128×128 and 64×64 PNG data URIs in `serverInfo.icons`, for both stdio and HTTP.
Set `OMNIFOCUS_MCP_ICON_PNG` to a readable PNG path to use your own icon. The image
is loaded at startup and embedded with its actual dimensions; an unreadable file
or invalid PNG header prevents startup. Clients can load the icon without a
separate image request. Display and caching depend on the client; reconnecting
may refresh its icon.

HTTP mode listens on 127.0.0.1 and accepts only `localhost` and `127.0.0.1` as the Host. To reach it from other devices on your tailnet, allow the Mac's MagicDNS name and publish the port with `tailscale serve`:

```bash
of mcp --http --allow-host <machine>.<tailnet>.ts.net
tailscale serve --bg --https=8443 http://127.0.0.1:3939
claude mcp add --transport http omnifocus https://<machine>.<tailnet>.ts.net:8443/mcp
```

Full mode is the default (31 tools, counting `search_tools`). Use `--mode read-only` for the 17-tool read-only allowlist; direct calls to excluded tools are rejected, including `get_perspective_tasks` because it changes the front window.

For an authenticated public reverse proxy, require Cloudflare Access JWT validation at the origin:

```bash
of mcp --http 3940 --allow-host omnifocus.example.com --mode full \
  --access-team-domain https://example.cloudflareaccess.com \
  --access-audience YOUR_ACCESS_AUDIENCE
```

Both Access options are required together; `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUDIENCE` provide the same configuration through environment variables. JWT validation applies on localhost too. The origin verifies the RS256 signature using the team's rotating JWKS, exact issuer, application audience, and expiry. Without Access configuration, anyone who can reach the listener can use its configured capabilities; keep that listener on a trusted tailnet.

With Access, `--scopes <file>` (or `OMNIFOCUS_MCP_SCOPES`) gives each service token or signed-in person the scope its entry names, and refuses any caller the file does not name:

```json
{
  "scopes": [
    { "name": "primary-agent", "serviceToken": "<client-id>.access", "access": "full" },
    { "name": "research-agent", "serviceToken": "<client-id>.access", "access": "read-write", "folders": ["<folder-id>"] }
  ]
}
```

A `read` or `read-write` scope reaches only its folders, the folders and projects beneath them, and those projects' tasks. Anything outside does not exist for the caller: references to it return `not_found`, exactly as a missing object does. Such a caller gets 22 tools (13 for `read`), without the Inbox readers, perspectives, or tag writes. A task it creates without a project or parent goes to the Inbox, marked with the scope's name, and it cannot read that task back. `of mcp --scopes <file> --check-scopes` validates the file and prints a summary without contacting OmniFocus; `--scope <name>` serves every request under one entry, for a local acceptance listener. A scope applies only on a listener that verifies Access, so give a scoped agent the public URL alone, never a tailnet or localhost listener. See [Scoped access](docs/mcp-operations.md#scoped-access).

See [MCP operations](docs/mcp-operations.md) for release, health checks, and separate public-listener and tunnel LaunchAgents.

## JSON Output

Commands print JSON to stdout, including argument errors. Help and version
output are plain text. `of mcp` uses stdout for the protocol in stdio mode.
Use `-c` or `--compact` for single-line JSON. To complete a task, use `--complete`.

```bash
of task list | jq 'length'                    # Count tasks
of task list | jq '.[] | .name'               # Task names
of task list --flagged | jq '.[] | {name, due}'  # Specific fields
```

## Task Schema

```json
{
  "id": "kXu3B-LZfFH",
  "name": "Task name",
  "completed": false,
  "completedByChildren": false,
  "dropped": false,
  "effectivelyActive": true,
  "flagged": true,
  "project": "Project Name",
  "projectId": "jP7w23xmz5G",
  "parentTaskId": null,
  "childTaskIds": [],
  "tags": ["tag1", "tag2"],
  "due": "2024-01-15T00:00:00.000Z",
  "defer": null,
  "planned": null,
  "estimatedMinutes": 30,
  "note": "Notes here",
  "added": "2024-01-01T10:00:00.000Z",
  "modified": "2024-01-10T15:30:00.000Z",
  "completionDate": null
}
```

## References and filters

A task, project, or folder is named by its ID or by its exact name. A name that
more than one object of that kind carries is rejected with `ambiguous`. The
error lists up to ten candidates by ID and state, remaining ones first, so the
next call can use an ID. Finished tasks count: a repeating task shares its name
with every completed occurrence. A tag is named by ID, by a unique name, or by a
`Parent/Child` path.

OmniFocus keeps a root task for every project, with the project's ID and name,
and `list_tasks` returns it alongside ordinary tasks. An `ambiguous` error
labels it `project`. A task update can change that root task's fields, such as
its name, flag, or due date. It cannot move, reorder, complete, drop, or delete
it: those are project operations.

`list_tasks.project` takes a project ID or unique name. `list_tasks.tag` takes a
tag ID, name, or path, and `list_projects.folder` takes a folder ID or name;
both include every tag or folder that carries the name. A filter is a non-empty
string: `null` and `""` are rejected rather than read as no filter. A filter
that matches no project, tag, or folder returns `not_found`, so an empty list
always means that nothing matched an object that exists.

`list_tasks.flagged` returns flagged tasks, including the ones OmniFocus marks
next, due soon, or overdue. It leaves out tasks OmniFocus reports as blocked,
such as one deferred to a later date, in an on-hold project, or waiting on an
earlier task in a sequential project. OmniFocus reports a deferred task that is
already overdue as overdue, so that one is included. With `includeCompleted` or
`includeDropped` it also returns finished flagged tasks.

## Writes

All MCP argument envelopes reject unknown fields. Updates require at least one
supported change. Validation and reference resolution precede writes; supported
idempotent updates succeed. Every written field is read back. If a write or its
readback fails, the fields already written are restored and the restoration is
checked. Completing and dropping a task run last and are not undone. Each error
states what the request left behind; see [Errors](#errors).

Names must not be empty. `estimatedMinutes` accepts nonnegative whole numbers,
including zero. A tag named twice in one request is assigned once.

Use `YYYY-MM-DD` or an ISO date and time. Without an offset, the CLI uses the
local clock. It rejects invalid dates such as `2026-02-30` and times the clock
skips, such as `2026-03-08T02:30` in New York. Use `Z` or an explicit offset
to specify an instant. Results show dates in UTC.

OmniFocus does not keep every note as written. It stores CR, CRLF, and Unicode
line separators as line feeds, drops byte order marks and control characters
such as form feed, and trims whitespace at either end. A note is therefore
checked by its text: line-break style, control characters, and whitespace at
either end are ignored, and any other difference fails. The response returns
the note as OmniFocus stored it. Names are kept as written.

`update_project.folder` accepts a folder ID or unique exact name; `null` or `""`
moves to the library root. `update_tag.parent` accepts a tag ID, unique name or
path; `null` moves to the tag root. `parentId` is an alias; conflicting parents
and tag cycles fail. `update_task.project` accepts a project ID or unique name;
`null` or `""` moves to the inbox. Omitted placement fields preserve location,
and so does naming the project or inbox a task is already at the top of; a task
nested under another task moves to the top level.

`create_task` and `update_task` accept `parent`, the ID or unique name of an
existing task in the Inbox or in a project. They append to that task's direct
children. Selecting the current parent preserves sibling order. Use one of
`parent`, `project`, `before`, or `after` per request. `parent` requires a
nonempty task reference. Moving a task under itself or a descendant fails.
Use `project` for the project root or the top of the Inbox.

`get_task`, `list_inbox`, and other task results expose `parentTaskId` and the
ordered `childTaskIds` of direct children. Child IDs include completed and
dropped children, which can be fetched with `get_task`. `list_inbox` lists
remaining tasks and subtasks. Inbox tasks have `projectId: null` at every depth.

To finish a project, call `complete_project` with its ID or unique name in
`idOrName`. It returns the updated project with `status: "done"` and
`completed: true`. Use `update_project` with `completed: false` to reopen it.

To reorder a project, pass either `before` or `after` to `update_project`, or
use `of project update <idOrName> --before <anchor>` or `--after <anchor>`.
The anchor must resolve by ID or exact unique name to another project in the
same folder or at the same library root. Use a separate call for `folder`,
`status`, or `completed` changes. A successful reorder places the project
immediately beside the anchor in the sidebar, accounting for intervening
subfolders.

Project create/update accepts `type`: `parallel`, `sequential`, or `single-action`.
`singleActionList` is a boolean alias. Existing `sequential` remains available;
contradictory arguments fail. Converting a single-action list to sequential
requires explicit `type: "sequential"` or `singleActionList: false`. Project
responses include `type`, `singleActionList`, and `folderId`; task responses add
`projectId` and `parentTaskId`, and tag responses add `parentId`.

Set **Complete with last action** with `completedByChildren: true` or
`completedByChildren: false` in `create_task`, `update_task`, `create_project`,
and `update_project`. The CLI equivalent is `--complete-with-last-action true`
or `--complete-with-last-action false` on task and project create and update.
Omitting the option preserves OmniFocus's value. `get_task`, `get_project`,
and the CLI `view` commands report the current value as `completedByChildren`.
You can set it on a task before adding children. Explicit writes on a
single-action list or its root task return an error.

Project status includes `done`, distinct from `dropped`. Project updates also
accept `completed: true` (done) or `false` (active). Explicit status filters include
matching projects regardless of default inactive exclusions. Existing project
statistics retain their historical `parallelProjects` count, which includes
single-action lists with `sequential: false`.

`update_task.before` and `after` accept exact sibling task IDs and preserve task
identity and descendants. Supply only one; ordering cannot combine with project,
completed, or dropped changes. Anchors must share the immediate container.
Project-scoped `list_tasks` accepts a project ID or unique name and returns native
outline order with filters preserving relative order.

CLI equivalents include `project create/update --type`, `--single-action-list`,
`project update --folder ""`, `tag update --parent`, and `task update --before` or
`--after`. Empty tag parent clears to root. `folder delete` and MCP `delete_folder`
only delete empty folders and require full mode. Every delete checks that the
object is gone and returns its `id` and `name`. Custom perspectives retain their
existing `id` field and add stable `identifier`; `get_perspective_tasks.name` also
accepts that identifier and switches the front window.

Repeating-task completion through `update_task` is rejected before any write: its
occurrence-creation semantics require a separate occurrence-aware contract.

## Errors

A failed command prints a JSON `error` and exits with code 1. A failed MCP tool
call returns the same JSON as its text content, with `isError: true`.

```json
{
  "error": {
    "name": "omnifocus_error",
    "detail": "Task not found: Buy milk",
    "statusCode": 404,
    "code": "not_found",
    "changes": "none"
  }
}
```

`changes` says what the failed request did to the database, and decides what to
do next. `code` says why it failed.

| `changes` | Meaning                                                   | What to do                             |
| --------- | --------------------------------------------------------- | -------------------------------------- |
| `none`    | Nothing changed.                                          | Correct the request and retry.         |
| `unknown` | The request may have been applied.                        | Read the object back before retrying.  |
| `partial` | Part of the request was applied and could not be undone.  | Read the object back and repair it.    |

A failed read always reports `none`.

| `code`                | Status | When                                                                  | `changes` on a write |
| --------------------- | ------ | --------------------------------------------------------------------- | -------------------- |
| `not_found`           | 404    | No object matches the reference.                                      | `none`               |
| `ambiguous`           | 400    | A name matches more than one object. Use an ID.                       | `none`               |
| `invalid`             | 400    | The object's state does not allow the request.                        | `none`               |
| `verification_failed` | 500    | OmniFocus did not keep a written value, and the write was undone.     | `none`               |
| `partial_write`       | 500    | A write failed and could not be undone.                               | `partial`            |
| `script_error`        | 500    | An unexpected failure inside OmniFocus.                               | `none` or `unknown`  |
| `bridge_error`        | 502    | `osascript` failed or returned unreadable output.                     | `unknown`            |
| `timeout`             | 504    | OmniFocus did not answer within 30 seconds.                           | `unknown`            |
| `expired`             | 504    | OmniFocus reached the request after its caller stopped waiting.       | `none`               |
| `forbidden`           | 403    | MCP only: the caller's scope does not allow the request.              | `none`               |
| `unresponsive`        | 503    | MCP only: OmniFocus has not answered since a call timed out.          | `none`               |
| `busy`                | 503    | MCP only: 16 operations are already running.                          | `none`               |

Arguments rejected before OmniFocus is contacted return `name: "cli_error"` with
status 400 and `changes: "none"`. Arguments that fail an MCP tool's input schema
are rejected by the MCP layer with a plain-text message and `isError: true`.
Consent failures are described under [Automation consent](#automation-consent).

A request that OmniFocus has not started by the time its caller stops waiting
never starts. Each script carries that moment and does nothing if OmniFocus
reaches it afterwards, so a call left queued behind a blocked OmniFocus is
harmless when the queue drains. A request OmniFocus had already started runs to
completion, which is why a timed-out write reports `unknown`.

After a timeout an MCP server stops sending calls to OmniFocus for 30 seconds
and answers `unresponsive` instead. It then admits one call at a time until
OmniFocus answers one, which reopens it; another timeout starts another 30
seconds. `get_perspective_tasks` waits 60 seconds rather than 30.

## Troubleshooting

**Permission denied**: Grant automation permission in System Settings > Privacy & Security > Automation.

**Task not found**: Use exact name or ID. IDs appear in JSON output.

**Multiple matches**: Use one of the IDs the error lists.

**Date format**: Use ISO format `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS`.

## Development

```bash
git clone https://github.com/stephendolan/omnifocus-cli.git
cd omnifocus-cli
bun install
bun run dev     # Watch mode
bun link        # Link globally as `of`
```

## License

MIT
