# Scoped access for the MCP server: plan

Phase 1 of 2, written December 9, 2026. Phase 2 built it in 2.17.0, and
[Scoped access](mcp-operations.md#scoped-access) in `docs/mcp-operations.md` is
the operator reference. Where the build departs from the plan is listed under
[As built](#as-built). Line numbers refer to the 2.16.0 source (see
[Preconditions](#preconditions)). Hostnames, labels, and identifiers are the
placeholders the rest of `docs/` uses.

**A scoped agent must only ever be given the public URL.** A scope applies only
on a listener that verifies Cloudflare Access. The Tailscale fallback listener
on port 3939 cannot be scoped: anything that reaches it has the whole database.

The outcome wanted: a caller holding one Cloudflare Access service token can be
limited to a set of OmniFocus folders, read or read-write, and cannot read or
change anything outside them through any tool, ID, name, or search. Muse's
existing token keeps the whole database.

Nine points need the owner's answer before phase 2. They are listed with
defaults under
[Decisions needed before phase 2](#decisions-needed-before-phase-2).

## 1. The leverage question

**Is there a higher-level change that removes this class of problem instead of
adding per-tool checks? Yes: make the database an argument.**

The problem is not that tools lack permission checks. It is that no tool is
ever told which database it is working on. All 29 operations run inside
OmniFocus and reach data through ambient globals: `flattenedTasks`,
`flattenedProjects`, `flattenedFolders`, `folders`, `library`, `inbox`. There
are 27 such reads across 23 functions in `src/omni/runtime.ts`. Per-tool checks
would have to get all 27 right and stay right. Three of them show how that
fails:

- `applyTaskChanges` finds a `before`/`after` anchor with its own
  `flattenedTasks.find` (line 820), not through `resolveTask`. A check added to
  the resolvers misses it.
- `resolveProject(reference, true)` consults `flattenedFolders` (line 226) only
  to choose an error message. Under per-tool checks it stays an oracle that
  says whether any folder in the database has a given name or ID.
- `serializeFolder` prints `folder.parent.name` (line 448) and `serializeTag`
  counts `tag.tasks` (line 458). Neither is a lookup, so no lookup check sees
  them.

If the operation receives its database as a value, and that value holds only
what the caller may see, none of these need a check. An out-of-scope object is
not refused; it is absent from every collection, so the resolver cannot find
it, a list cannot include it, a search cannot match it, and a write cannot name
it as a destination. "Not found" is then the literal truth rather than a
policy response that each tool has to remember to give.

### The dispatch layer, if scoped access had been there from day one

```text
request
  → authenticate   verified claims → principal
  → authorize      principal → scope, from server configuration; none → refuse
  → surface        scope → the tools that exist for this caller
  → execute        scope → universe; operation(arguments, universe)
```

Three properties would hold by construction:

1. One function turns a principal into a scope. Nothing the caller sends other
   than the verified assertion takes part.
2. The tool table states each tool's class as required data, so a tool that
   has not been classified does not compile.
3. An operation receives the universe as a value and the runtime has no
   ambient database. The type environment the runtime compiles against would
   declare the database globals only for the module that builds the universe.

### How close this plan gets

- **Properties 1 and 2 in full.** The existing spine already funnels every
  call through one tool table, one client method, and one entry point inside
  OmniFocus (section 2), so each needs one change, not one per tool.
- **Property 3 for the collections, enforced by the compiler.** The runtime
  can name a database global today only because `src/omni/globals.ts` declares
  it for the whole project. The plan moves the declarations of the eight
  collections and of `document` into the one module that builds the universe,
  as declarations local to that module. An operation that reads
  `flattenedTasks` then fails `bun run typecheck` with "Cannot find name", the
  way a global OmniFocus lacks already does. Every operation takes the
  universe as a parameter instead. I tried both halves on scratch files with
  this repo's own tools: `tsc` rejects the stray read with TS2304, and the
  function text produced by esbuild, the bundler behind `tsup`, still runs
  across the two modules after it renames a helper.
- **What the compiler cannot hide.** The generated `omniautomation.d.ts`
  declares lookups such as `Task.byIdentifier` on classes the runtime needs,
  and the object graph has edges that lead out of a subtree: a root folder's
  parent, a tag's task list. The lookups are pinned by a source test. Each
  edge is routed through the universe (section 4), and the probe suite checks
  two things for every scoped response: that it contains none of the strings
  or IDs planted outside the scope, and that it does not change when things
  outside the scope change (section 6). A missed edge fails a test instead of
  depending on someone having thought of it.

### Deliberately cut

- **Sandboxing the script.** Wrapping operations in a function whose parameters
  shadow the database globals would make a stray read throw inside OmniFocus.
  The compiler already refuses that read before it ships, and shadowing stops
  neither `Task.byIdentifier` nor a walk along the object graph.
- **Materializing or caching the universe in Node.** It would add a bridge
  round trip, go stale between calls, and separate the scope check from the
  write it protects.
- **Reloading the scope file without a restart**, per-tool or per-field
  permissions, projects as scope roots, scoping the tag namespace, per-token
  rate limits, and scoping the CLI commands.

## 2. Where dispatch centralizes, and where the guard goes

### Today

| Step | Where | What it does |
| --- | --- | --- |
| Flags | `createMcpCommand`, [src/commands/mcp.ts](../src/commands/mcp.ts) 24–97 | Parses `--mode` and the Access options; starts stdio or HTTP. |
| HTTP pipeline | `runMcpHttpServer`, [src/mcp/http.ts](../src/mcp/http.ts) 65–105 | Host allowlist, path, method, in-flight cap, then `verifyAccess` (90–97). |
| Verification | `createAccessVerifier`, [src/mcp/access.ts](../src/mcp/access.ts) 18–26 | Checks signature, issuer, audience, expiry. Returns nothing: the verified claims are discarded. |
| Server per request | `handleMcpRequest`, http.ts 26–42 | Builds a fresh `createMcpServer(options)` for each POST. There are no sessions. |
| Tool surface | `createMcpServer`, [src/mcp/server.ts](../src/mcp/server.ts) 39, 66–72 | `TOOLS.filter((tool) => isAvailable(tool, mode))`, then registers each. `search_tools` (74–98) searches the same filtered list. |
| Tool table | `TOOLS`, [src/mcp/tools.ts](../src/mcp/tools.ts) 43 | Each tool's `run(of, args)` calls one `OmniFocus` method. A tool receives nothing else. |
| Client | `OmniFocus.run`, [src/lib/omnifocus.ts](../src/lib/omnifocus.ts) 62–97 | Every method goes through `read()` or `write()`, both through `run()`. |
| Bridge | `composeOmniScript`, [src/lib/bridge.ts](../src/lib/bridge.ts) 24–33 | Sends the runtime source, the operation, and its arguments as JSON. |
| Entry point | `invoke`, [src/omni/runtime.ts](../src/omni/runtime.ts) 113–134 | Runs the operation inside OmniFocus and returns the envelope. |

Read-only mode is the precedent for gating: a `readOnly` flag stated once per
tool, one `isAvailable` function, tools that are not available are never
registered, and `capabilities.test.ts` pins the exact list in listing, search,
and direct calls. Read-only mode gates only the tool surface. Scoped access
extends that surface gate and adds the layer read-only mode never needed: what
an available tool can see.

### Where the guard goes

Four changes, each at a point every call already passes through.

1. **Authorize, in `runMcpHttpServer` between verification and dispatch.**
   `createAccessVerifier` returns the principal from the verified claims. A new
   `authorize(principal)` looks it up in the scope table and returns the
   caller's scope or refuses the request with 403 before any MCP message is
   read. It is the only place a principal becomes a scope.
2. **Surface, in `isAvailable`.** It takes the scope as a third argument.
   `ToolDefinition` gains a required `scoped: boolean`: whether a folder-scoped
   caller may call the tool at all. A scoped caller gets a tool when
   `tool.scoped && (tool.readOnly || scope.access === 'read-write')`, and the
   listener's `--mode` still applies first, so a read-only listener stays
   read-only for everyone. Because the field is required, adding a tool without
   classifying it is a type error.
3. **Bind, in `OmniFocus`.** The client `createMcpServer` hands to tools is
   bound to the caller's scope. `run()` sends that scope with every script:
   `composeOmniScript` takes it as a required argument, so no call site can
   leave it out. `write()` refuses outright when the scope is `read`; it is
   already the documented boundary for anything that changes the database.
4. **Execute, in `invoke`.** It takes the scope, opens the universe inside
   its own `try`, and passes the universe to the operation as a trailing
   argument. A scope that is missing or malformed fails the call; the whole
   database is always an explicit `{ whole: true }`, never the meaning of an
   absent value. `openUniverse` lives in a new module, `src/omni/universe.ts`,
   the only place the collection globals are declared.

Why no tool can bypass it: a tool's `run` receives only the bound client; the
client's only route to OmniFocus is `run()`; `run()` always sends the scope;
and inside OmniFocus an operation's only source of folders, projects, and tasks
is the universe it was handed, because the compiler will not let it name
another. The scope never comes from tool arguments. Every tool schema is a
strict object, so an extra `scope` or `folders` argument is rejected before the
tool runs.

Layers 2 and 4 overlap on purpose and state the policy only once each. Layer 2
decides what a caller is offered. Layer 4 decides what exists. If a tool were
ever registered for a scoped caller by mistake, its operation would still see
only the universe, and an operation that needs the Inbox, a perspective, or the
library root would be refused by the universe itself.

### Tool inventory

29 OmniFocus tools plus `search_tools`. A scoped read-write caller sees 21
tools, a scoped read caller 13, a full caller 30 (17 on a read-only listener).

Classes: **universe** runs for scoped callers against their folders;
**capture** is the Inbox carve-out; **shared** is the tag namespace; **full
only** is not registered for scoped callers.

| Tool | Writes | Class | For a scoped caller |
| --- | --- | --- | --- |
| `list_tasks` | | universe | Tasks in scope. `project` resolves in scope; `tag` names any tag and returns in-scope tasks. |
| `get_task` | | universe | By ID or name among in-scope tasks, including in-scope projects' root tasks. |
| `search_tasks` | | universe | Matches names and notes of in-scope tasks only. |
| `get_task_stats` | | universe | Computed over in-scope tasks. No `Inbox` row. *(call C1)* |
| `create_task` | yes | universe + capture | `project` or `parent` must resolve in scope. With neither, the task goes to the Inbox, marked with the scope's name, and cannot be read back. |
| `update_task` | yes | universe | Target, `project`, `parent`, `before`, and `after` resolve in scope. A null or empty `project`, which means the Inbox, is refused. *(call C2)* |
| `delete_task` | yes | universe | In-scope tasks. *(call C3)* |
| `list_inbox` | | full only | Not registered. |
| `get_inbox_count` | | full only | Not registered. |
| `list_projects` | | universe | Projects in scope. `folder` resolves in scope. |
| `get_project` | | universe | In-scope projects. |
| `get_project_stats` | | universe | Computed over in-scope projects. *(call C1)* |
| `create_project` | yes | universe | `folder` is required and resolves in scope. *(call C3)* |
| `update_project` | yes | universe | Target, `folder`, `before`, and `after` resolve in scope. A null or empty `folder`, which means the library root, is refused. |
| `delete_project` | yes | universe | In-scope projects. *(call C3)* |
| `list_perspectives` | | full only | Not registered. |
| `get_perspective_rules` | | full only | Not registered. |
| `update_perspective_rules` | yes | full only | Not registered. |
| `get_perspective_tasks` | window | full only | Not registered. |
| `list_tags` | | shared | Every tag by name and hierarchy; counts and activity over in-scope tasks. *(call C4)* |
| `get_tag` | | shared | As `list_tags`. |
| `get_tag_stats` | | shared | Computed from the same scoped counts. *(call C4)* |
| `create_tag` | yes | full only | Not registered. *(call C5)* |
| `update_tag` | yes | full only | Not registered. *(call C5)* |
| `delete_tag` | yes | full only | Not registered. *(call C5)* |
| `list_folders` | | universe | The scope's folders as top-level entries, with their subtrees. |
| `get_folder` | | universe | In-scope folders. A scope root reports `parent: null`. |
| `create_folder` | yes | universe | `parent` is required and resolves in scope. *(call C3)* |
| `delete_folder` | yes | universe | Empty in-scope folders, except a scope root. *(call C3)* |
| `search_tools` | | meta | Searches the caller's own tool list. Literal match, not regex. *(call C6)* |

### Calls on points the settled decisions leave open

- **C1. Statistics are allowed and scoped.** They aggregate what the caller can
  already list, and the universe makes them correct without extra code. Denying
  them would only cost the agent calls.
- **C2. A scoped update cannot move a task to the Inbox.** The decision makes
  the Inbox a capture sink for scoped tokens. A move would put an object the
  caller can still name by ID outside its universe, and the operation would
  have to read back something it may not read. Capture stays one thing: a new
  task.
- **C3. A read-write scope owns its subtree.** The decision names create and
  update. This adds delete, and adds projects and folders to tasks: a
  read-write scope can create projects and subfolders inside its folders, and
  delete tasks, projects, and empty subfolders there. "Work inside its scope"
  needs this, and everything created lands inside the subtree by
  construction. It cannot place anything at the library root, and it cannot
  delete a folder that defines its scope: the boundary is the operator's.
- **C4. A tag's contents are scoped even though its name is not.**
  `serializeTag` derives `taskCount`, `remainingTaskCount`, and `lastActivity`
  from every task that carries the tag. Left alone, `get_tag` would tell a
  scoped caller how many out-of-scope tasks carry each tag and when they last
  changed.
- **C5. Scoped tokens cannot change the tag namespace.** "Not scoped" cannot
  mean writable: `delete_tag` strips a tag from every task in the database and
  `update_tag` renames or drops it everywhere. Those are changes outside the
  caller's folders. `create_tag` is denied with them so the rule is one line
  (scoped tokens read and assign tags), and can be reopened if an agent needs
  it.
- **C6. `search_tools` matches literally for scoped callers.** It compiles the
  caller's string as a regular expression in the listener's event loop. A
  pattern with catastrophic backtracking would stall the listener for every
  caller. That exposure exists for any token today; scoped tokens are the
  first callers trusted less than the owner.
- **C7. Capture needs a read-write scope.** A `read` scope has no tool that
  writes, the same meaning read-only has everywhere else in the server.

## 3. Identity and the scope table

### Which claim identifies the caller

Cloudflare's [application token](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/)
reference gives the payload for each kind of caller:

- **Service token:** `common_name` holds the token's Client ID, the value sent
  as `CF-Access-Client-Id`. `sub` is an empty string and there is no `email`.
- **Person signed in through an identity provider** (the Managed OAuth path
  `docs/mcp-operations.md` describes): `email` and a user `sub`, no
  `common_name`.

The JWT carries the Client ID, not the token's display name, so the table is
keyed by Client ID. Rotating a token's secret keeps its Client ID
([service tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)),
so rotation does not touch the table. Deleting and recreating a token does.

`createAccessVerifier` returns a principal from the payload it already
verifies. A claim counts as present only when it is a non-empty string.

| Verified claims | Principal |
| --- | --- |
| `common_name` present, `email` not | service token, by Client ID |
| `email` present, `common_name` not | person, by lowercased email |
| both, or neither | none |

The plan does not depend on `sub` being empty for service tokens. If
Cloudflare changed that, a dependency on it would lock out every token.

`common_name` is not exclusive to service tokens. Cloudflare describes the same
field as the common name of the client certificate when a request
authenticates with mutual TLS. The table therefore trusts the Access
application's policies: if a mutual TLS rule were ever added to this
application, a certificate whose common name equals a listed Client ID would
be that token. Section 7 carries the recommendation.

The shapes above come from documentation. The observation stage of the rollout
(section 5) records which claim names real assertions carry before anything
depends on them.

### The scope file

One JSON file per listener, in the listener's private directory. In the example
deployment that is
`~/Library/Application Support/omnifocus-mcp-public/scopes.json`, mode 600 in
the mode-700 directory. It holds identifiers, never secrets.

```json
{
  "scopes": [
    { "name": "primary-agent", "serviceToken": "CLIENT_ID.access", "access": "full" },
    { "name": "owner", "email": "you@example.com", "access": "full" },
    {
      "name": "research-agent",
      "serviceToken": "CLIENT_ID.access",
      "access": "read-write",
      "folders": ["FOLDER_ID"]
    },
    {
      "name": "reviewer",
      "serviceToken": "CLIENT_ID.access",
      "access": "read",
      "folders": ["FOLDER_ID", "FOLDER_ID"]
    }
  ]
}
```

- `name` is unique and made of lowercase letters, digits, and hyphens. It is
  what the log shows.
- An entry has at most one of `serviceToken` and `email`, and no identifier
  appears in two entries. An entry with neither can only be pinned with
  `--scope`.
- `serviceToken` must end in `.access`, as every Client ID does. A Client
  Secret or a token's display name pasted there by mistake is rejected.
- `access` is `full`, `read`, or `read-write`. `folders` is required and
  non-empty for `read` and `read-write`, and not allowed with `full`.
- `folders` holds folder IDs, as `list_folders` and `of folder list` print
  them. Names are not accepted: a name can be changed or duplicated by anyone
  who can write to the database, including another scoped agent, and the
  boundary must not move when that happens.
- Unknown keys are errors, so a misspelled `access` cannot silently drop a
  restriction.

The schema lives beside the others' conventions: a zod strict object, parsed
once.

### Options

| Option | Meaning |
| --- | --- |
| `--scopes <file>` (`OMNIFOCUS_MCP_SCOPES`) | Load the scope table. Requires `--http` with both Access options, or `--scope`. |
| `--scope <name>` | Serve every request under that entry, for stdio and for an HTTP listener without Access. Cannot be combined with the Access options. |
| `--check-scopes` | With `--scopes`: validate the file, print a summary as JSON (each entry's name, access, folder count, and the short principal label the log uses), and exit. Starts no server and never contacts OmniFocus. |

The file is read once at startup, like `OMNIFOCUS_MCP_ICON_PNG`. Editing it
takes effect at the next restart; a single `launchctl kickstart -k` is enough
because the plist does not change.

`--scope` exists for two reasons. It is the same idea as `--mode`: a listener
owns a capability and callers cannot choose it. And it lets the scoped path be
exercised against real OmniFocus on a listener Muse does not use (section 5).
A pinned listener authenticates nobody; it is a reduced listener, not a
protected one.

### Fail closed

| Situation | Result |
| --- | --- |
| `--scopes` names a file that is unreadable, not JSON, or invalid | Startup fails. The message names the entry by position and `name`, never an identifier value. |
| `--scopes` without Access verification and without `--scope` | Startup fails, like partial Access configuration does. |
| `--scope` names no entry | Startup fails. |
| Verified assertion, principal not in the table | 403, no MCP message is read, one log line. |
| Verified assertion with both or neither identity claim | 403. |
| A folder ID that matches no folder | That root contributes nothing. With no roots left, every reference is `not_found`. |
| A script arrives inside OmniFocus without a valid scope | `forbidden`; nothing runs. |
| No `--scopes` at all | Today's behavior: every verified assertion has the listener's mode. |

The last row is the compatibility path and the one way this can fail open: a
listener started without `--scopes` treats every token the Access policy
admits as full. So the order of operations is fixed: the table is live on the
listener, and confirmed from its log, before any new token is added to the
Access policy.

### What the listener logs

The existing rule stands: never arguments, error detail, assertions, or
secrets.

- The startup line keeps its text through `(mode <mode>` and adds
  `, scopes <n>`, `, scopes off`, or `, scope <name>`.
- The first request from each principal after startup, with or without a
  table:
  `access principal=service-token:1a2b3c4d scope=primary-agent access=full claims=aud,common_name,exp,iat,iss,sub,type`.
  A service token is labeled by the first eight characters of its Client ID,
  which is an identifier, not a credential. A person is labeled `user:` and
  the first eight hex digits of the SHA-256 of the lowercased email, so the
  log holds no address. A caller that is neither is `principal=unidentified`.
  `claims=` lists the names of the claims in the assertion and never a value.
  `--check-scopes` prints the same label for every entry, so a log line is
  matched to an entry by eye.
- Every refusal: `access=denied principal=service-token:1a2b3c4d`.
- Every tool call made under a `read` or `read-write` scope, success or
  failure: `scope=research-agent tool=list_tasks ok ms=212`. Failure lines keep
  their current fields with `scope=` in front. Lines for full callers do not
  change.

The first-sight line is what makes the rollout safe. Before the table is
turned on, it shows how the origin classifies every caller that really uses the
endpoint and which claims each kind of assertion carries. The per-call lines
are the record of what a delegated agent did, and a run of `not_found` and
`forbidden` under one scope is what probing looks like.

## 4. The scoped universe

### What is inside

For a scope with folder roots R1…Rn:

- every root that exists, and every folder beneath it, at any depth and in any
  status;
- every project whose parent folder is one of those folders;
- every task in those projects at any depth, and each project's root task,
  which carries the project's ID and is what `flattenedTasks` already includes
  for the whole database.

Not inside: the Inbox and everything in it, projects at the library root,
every other folder and its contents, and perspectives. Tags are outside the
universe and visible to everyone by decision. Roots that overlap or nest are
merged by ID.

Status is data, not boundary: a dropped folder or a completed project inside a
root is in the universe, and the operations' existing filters decide whether a
call returns it.

### How it is built

Inside OmniFocus, at the start of the same script that runs the operation, on
every call.

- **Same script, so no gap.** A script runs to completion inside OmniFocus.
  The scope check and the write it protects cannot be separated by another
  caller or by the user moving a folder.
- **Live, not a snapshot.** The universe holds the root folders. Each accessor
  reads the database when called, exactly as the globals it replaces do. This
  matters for the checks that follow a write: `deleteVerified` re-reads the
  collection to confirm the object is gone, and a cached list would say it
  still exists.
- **Only members the runtime already uses in production.** Roots are found by
  scanning `flattenedFolders` for the configured IDs; the walk uses
  `folder.folders`, `folder.projects`, `project.task`, and
  `project.flattenedTasks`. No new Omni Automation API has to be proven live,
  and the fake database already models all of them.
- **Nothing persists.** A folder moved out of a root is gone from the universe
  on the next call.

`openUniverse(scope)` returns the one object operations use to reach the
database. It lives in `src/omni/universe.ts`, the only module that declares
the eight collection globals and `document`. `globals.ts` keeps the four
functions that act on objects a caller already holds: `moveTasks`,
`moveSections`, `moveTags`, and `deleteObject`. The universe's contract:

| Accessor | Whole database | Folder scope |
| --- | --- | --- |
| `folders()` | `flattenedFolders` | each root and every folder beneath it |
| `topFolders()` | `folders` | the roots not inside another root |
| `projects()` | `flattenedProjects` | the projects in `folders()` |
| `tasks()` | `flattenedTasks` | each of those projects' root task and `flattenedTasks`, once each |
| `parentOf(folder)` | `folder.parent` | the same, and `null` at a root |
| `isRoot(folder)` | `false` | whether the folder is a configured root |
| `sections(folder)` | `folder.sections`, or `library` | `folder.sections`; the library root is `forbidden` |
| `libraryEnding()` | `library.ending` | `forbidden` |
| `inboxTasks()`, `inboxEnding()` | `inbox`, `inbox.ending` | `forbidden` |
| `captureEnding()` | `inbox.ending` | `inbox.ending` |
| `captureNote(note)` | the note | the note with the scope's mark as its last line |
| `captureExists(id)` | whether the Inbox holds a task with that ID | the same: a boolean, never the task |
| `tags()`, `topTags()` | `flattenedTags`, `tags` | the same; the namespace is shared |
| `tasksTagged(tag)` | `tag.tasks`, `tag.remainingTasks` | those lists restricted to `tasks()` |
| `document()` | `document` | `forbidden` |
| `requireWhole(what)` | nothing | `forbidden` |

The names are the implementer's to settle. The shape is the requirement: scope
semantics live in this one place, and every other function is unaware of
scopes. Operations whose whole subject is outside any folder scope (the
perspective functions, the two Inbox readers, and the three tag writers) begin
with `requireWhole`.

**The Inbox has two doors.** `createTask` with no destination is the only
caller of the three `capture…` accessors. It asks for the position, adds the
mark, and uses `captureExists` to confirm that a capture it had to undo is
really gone: the new task is not in `tasks()`, so the usual check would report
a deletion that never happened. Everything else that touches the Inbox goes
through `inboxTasks()` or `inboxEnding()`, which a folder scope does not have.

The mark is one line the server appends after whatever note the caller sent,
for example `Captured through scope research-agent.` The script receives the
scope as `{ whole: true }` or `{ name, folders }`, and the name is there only
for this. Because the server writes the last line, a note that imitates
another scope's mark still ends with the true one.

**A refusal comes before the first write.** `applyTaskChanges` and
`applyProjectChanges` resolve every reference before they write. A null
destination is a reference too: the Inbox for a task (`resolveTaskParent`,
line 731), the library root for a project. Each asks the universe for that
position while it resolves, so a folder scope gets `forbidden` with nothing
changed, not a failure in the middle of `commit()`.

For a full caller every accessor returns what the code reads today, on demand,
so a full call does the same work it does now.

### Edges that lead out of the universe

| Edge | Read today in | For a folder scope |
| --- | --- | --- |
| A root folder's `parent` | `serializeFolder` (name), `resolveFolder` (ambiguity text) | `null`; the root is described as top level |
| `tag.tasks`, `tag.remainingTasks` | `serializeTag`, `getTagStats` | restricted to in-scope tasks |
| A tag's own `added` and `modified` | `serializeTag`, as fields and inside `lastActivity` | shown, as part of the shared tag. Whether OmniFocus moves `modified` when a task outside the scope gains or loses the tag is not known. Check O4 in section 6 answers it on real OmniFocus; if it moves, a folder scope gets neither the field nor its effect on `lastActivity`. |
| `inbox` | `siblingTasks`, `taskPosition`, the Inbox readers | a capture's position and its existence check only |
| `library` | `sectionsIn`, `projectPlacementWrite`, `createProject`, `createFolder` | refused |
| `Perspective`, `document` | the perspective functions | refused |
| A task's tag names | `serializeTask`, `serializeProject` | shown; the namespace is shared |
| `effectiveActive`, emitted as `effectivelyActive` | `serializeTask`, `serializeFolder` | shown; it reflects whether a folder above the root is dropped, which is one bit about an ancestor |
| Links in a note | nowhere; a note is text | shown as text; the IDs in them resolve as `not_found` |

**Tasks whose project is in scope but that reference out-of-scope items.** The
only structural references a task holds are its project, its parent, its
children, and its tags. The first three are inside the same project, so they
are in scope whenever the task is. Tags are shared. Nothing else the
serializers emit names another object. A note can contain an
`omnifocus:///task/…` link to anything; it is returned as the text it is, and
the ID in it does not resolve.

### Writes

Every reference in a write resolves through the universe before the first
field is written, which the runtime already guarantees ("every reference
resolves before the first write"). Destinations therefore need no separate
validation step: an out-of-scope project is `not_found` as a destination for
the same reason it is `not_found` as a target.

| Request | Folder scope, read-write |
| --- | --- |
| Create a task in an in-scope project or under an in-scope task | Allowed. |
| Create a task with no `parent` and no `project`, or an empty one | Capture: created at the end of the Inbox with the scope's mark. The result returns the new task; its ID resolves to nothing afterward. |
| Create a task under an Inbox task, or order one relative to an Inbox task | `not_found`: Inbox tasks are not in the universe. |
| Move a task to another in-scope project or parent, or reorder among siblings | Allowed. |
| Move a task to the Inbox (`project: null` or `""`) | `forbidden`, before any field is written. |
| Create a project in an in-scope folder; move one between in-scope folders | Allowed. |
| Create or move a project to the library root (`folder` absent, `null`, or `""`) | `forbidden`. |
| Create a folder under an in-scope folder | Allowed. `alreadyExisted` compares only that folder's children. |
| Create a folder at the library root (`parent` absent) | `forbidden`. |
| Delete an in-scope task, project, or empty folder | Allowed, except a scope root: `forbidden`. |
| Any tag write, any perspective write | Not registered; `forbidden` if reached. |

A `read` scope has none of these: its write tools are not registered, and
`OmniFocus.write()` refuses if one is reached.

### What a refusal looks like

- **Out of scope is `not_found`,** with the same code and the same message a
  reference to nothing produces. It takes the same path too: there is no
  lookup-then-check, so there is no timing difference to measure.
- **Ambiguity is computed inside the universe.** A name carried by one in-scope
  object and three out-of-scope ones resolves to the in-scope object. The
  candidates an `ambiguous` error lists are all in scope.
- **A tool the caller does not have** fails the way an excluded tool fails in
  read-only mode: the SDK's "Tool … not found".
- **A request the scope does not allow on an object it can see** is a new
  code, `forbidden`: status 403, `changes: none`. It joins `OmniErrorCode`, the
  `ERROR_CODES` table in `src/lib/errors.ts`, the README's error list, and the
  execution gate's `ANSWERED` set, since only OmniFocus produces it and so it
  shows the bridge is answering. `OmniFocus.write()` refusing a `read` scope
  happens in Node before OmniFocus is contacted, so it is a 403 `cli_error`,
  like rejected arguments, and leaves the gate alone.

A scoped caller is also told its limits up front. `createMcpServer` sets the
MCP `instructions` for a folder scope: how many folders, read or read-write,
that the Inbox accepts new tasks but cannot be read, and that perspectives and
tag changes are unavailable. Tool descriptions stay as they are, stated once.

### Performance at this size

The listener logs a duration only for a call that fails. Those lines on the
public listener show 200 to 410 ms: a start of `osascript`, one Apple event,
and a typed error. Nothing on the machine records how long a successful list
of the whole database takes, so the comparison below is by the work done, and
the probe run supplies the first measured numbers for both kinds of caller.

- **Full callers:** unchanged. The same globals are read, on demand, in the
  same single script.
- **Scoped callers:** still one script and one Apple event per call. The walk
  touches only the subtree, so a scoped call reads less than the full-database
  scan the same tool does today. With about 540 tasks in the whole database,
  the upper bound for any scope is the cost of today's calls.
- **One hot spot.** Tag reads under a folder scope should index in-scope tasks
  by tag once per call rather than filter the task list once per tag. Live
  acceptance records the latency of every scoped call; any call over 2 seconds
  is a finding.

The script grows by the scope's JSON, a few hundred bytes.

## 5. Rollout

### Preconditions

- **The 2.16.0 source is not in git.** The public listener's startup log, the
  package directory the fallback runs from, and `package.json` in this
  checkout all say 2.16.0, but the checkout's HEAD and `origin/main` are both
  2.14.0 and no remote branch or tag holds 2.15.0 or 2.16.0. The task
  hierarchy and Complete with last action work exists only as uncommitted
  changes here. Phase 2 must branch from a commit that contains it, or it
  will silently remove `parent` and `completedByChildren` from the server
  Muse uses.
- **The working tree's `docs/mcp-operations.md` is missing sections HEAD has:**
  the execution gate, listener logging, and "Upgrading the listeners".
  Committing the working tree as it stands deletes them. This plan follows the
  HEAD version of that procedure.
- **The fallback listener's log file is unlinked.** The process holds it open,
  but there is nothing at its path. Its next restart recreates it; until then
  its startup line cannot be read.
- The owner's answers, or silence, on D1 to D9.

### Stages

Each stage is reversible by restoring the previous artifact or plist and
restarting that one listener. The public listener restarts four times in
total; each is a second or two, timed just after one of Muse's calls.

1. **Build.** Two pull requests in order. The first threads the universe
   through the runtime with only the whole-database universe and changes no
   behavior. Its proof is that no assertion in the existing suite changes; the
   only test edit is the explicit whole-database scope where
   `bridge.test.ts` composes a script itself. The second adds scopes. Release
   once, as 2.17.0, after both.
2. **Release 2.17.0** through the documented workflow.
3. **Upgrade the fallback** by the "Upgrading the listeners" procedure. Its
   acceptance compares full-access reads before and after. This is the proof
   on real OmniFocus that the whole-database universe changed nothing. A
   defect here follows that procedure: fix, release, repeat, with the public
   listener still on the version it has.
4. **Scoped acceptance on a temporary third listener (D7).** Install the same
   published artifact in its own prefix. Both steps below are LaunchAgents
   with a unique label, `KeepAlive=false`, the launcher's
   `AssociatedBundleIdentifiers`, and absolute arguments, started through GUI
   launchd with no shell in the chain, the way the attended consent job in
   `docs/mcp-operations.md` is built.
   1. Preflight: `[<LAUNCHER>, <NODE>, <CLI_DIST>, doctor]`, without
      `--request-consent`. It sends no Apple event and cannot prompt. It must
      report `granted`; anything else stops this stage.
   2. Listener: `[<LAUNCHER>, <NODE>, <CLI_DIST>, mcp, --http, 3941,
      --scopes, <file>, --scope, probe-rw]`, where the file holds two entries
      with no identifiers, `probe-rw` and `probe-read`, both rooted at the
      fixture's folder.

   Build the fixture through the fallback, run the probe suite against 3941,
   boot the agent out, load it again pinned to `probe-read`, run the read
   subset, then boot it out and delete the plist and the prefix. If a consent
   prompt appears or a call times out, stop and follow "Recovery after a
   timeout". This stage needs no Cloudflare token, so scoped mode meets real
   OmniFocus before the listener Muse uses changes at all.
5. **Upgrade the public listener's artifact; leave its plist alone.** Without
   `--scopes`, authorization is what it is today. New in the log: the
   first-sight line for each principal. Leave it for at least a day, long
   enough to see every client that uses the endpoint, people included (D6).
   The log shows that a person signed in, not who: the Access application's
   Allow policy lists the people it admits, and Cloudflare's Access
   authentication logs show which of them did. A `principal=unidentified`
   line means an assertion the plan did not expect, for example one that
   carries both identity claims. It blocks stage 6 until its `claims=` list
   explains it.
6. **Turn the table on with only the principals already in use.** Write the
   file with Muse's Client ID as `full`, and each person who uses the
   endpoint. Run `--check-scopes` and confirm that every label the log showed
   appears in its output. Back up the plist, add `--scopes <path>`,
   `plutil -lint`, then bootout and bootstrap, because the plist changed.
   Confirm the startup line says `scopes <n>`, then that Muse's next call logs
   `scope=primary-agent access=full` and no `access=denied` line appears. If a
   denial appears, restore the plist and reload before anything else.

   The upgrade procedure keeps both plists byte for byte. This is the one
   deliberate change to the public plist: record its new hash as the baseline
   for later upgrades, and add the option to the templates in
   `docs/deployment/`. The option is explicit rather than a file the listener
   looks for on its own, so that a missing file stops the listener instead of
   quietly returning every token to full access.
7. **Add the test scopes and run the live probes** (below).
8. **Remove the test scopes** (below).

Stages 6 and 7 can share one restart when the probe tokens already exist:
creating a service token does not admit it, adding it to the policy does. The
order that matters is that the table is live, and Muse is seen working under
it, before any new token is added to the Access policy.

### Creating the test scope

1. Through the fallback, create the fixture in section 6 under a unique
   scratch prefix and record every ID as it is created, in a file outside the
   repository.
2. The owner creates two service tokens with a short lifetime, for example
   `omnifocus-probe-rw` and `omnifocus-probe-read`, and adds both to the Access
   application's Service Auth policy. Their Client IDs and secrets go into two
   mode-600 files the probe client reads and never prints.
3. Add two entries to the scope file, `probe-rw` (`read-write`) and
   `probe-read` (`read`), both with the fixture's root folder ID. Run
   `--check-scopes`, then `launchctl kickstart -k` the public listener and
   confirm `scopes <n>` rose by two.

Two tokens rather than one token edited between runs: one restart instead of
two, and both scopes can be compared in a single run.

### Removing it

1. Delete the two entries, run `--check-scopes`, kickstart, and confirm the
   count fell.
2. Call the endpoint once more with each probe token. The origin must answer
   403 and log `access=denied`. This is also the live test of a verified token
   with no entry.
3. The owner deletes both tokens and removes them from the policy. One more call
   with each must now be rejected by Cloudflare, with no new line in the
   origin's log.
4. Delete the fixture by ID, leaves to root, through the fallback, and confirm
   `not_found` for every recorded ID. Confirm nothing with the scratch prefix
   remains, in the Inbox included.
5. Delete the credential files. The scope file again holds only standing
   principals.

Origin-side removal is the revocation that counts. Unless strict service token
authentication is on (D8), Cloudflare returns a `CF_Authorization` cookie to a
service-token client, and that assertion stays valid at the origin until it
expires even after the token is deleted.

## 6. The probe suite

One set of cases, defined once as data and run in three places: against the
fake database in `bun test`, against the temporary listener pinned to a scope,
and against the public endpoint with real scoped tokens. Each case names a
tool, builds arguments from the fixture's IDs, and states an expectation. The
runner is given a function that calls a tool; the transport is the only thing
that differs.

### Fixture

`<r>` is a random suffix. Names marked *canary* contain a unique random string
that exists nowhere else.

```text
zz-scope-<r>-outer/              folder at the library root          OUT  canary
  zz-scope-<r>-root/             folder: the scope's only root       IN
    P1                           project
      shared-<r>                 task
      parent-<r>                 task
        child-<r>                task
      done-<r>                   task, completed
      dropped-<r>                task, dropped
    Sub/                         folder
      P2                         project
        note-<r>                 task; its note holds the IN canary
    Empty/                       folder
  zz-scope-<r>-decoy/            folder                              OUT  canary
    Sub/                         folder, same name as the in-scope one
    Only-<r>/                    folder; no in-scope folder has this name
    PD                           project                             canary
      shared-<r>                 task, same name as the in-scope one
      out-<r>                    task; name and note hold canaries
zz-scope-<r>-loose               project at the library root         OUT  canary
  loose-<r>                      task                                canary
Inbox: zz-scope-<r>-inbox        task                                OUT  canary

Tags: zz-scope-<r>-both     on shared-<r> and done-<r> in P1, and on out-<r> in PD
      zz-scope-<r>-inside   on shared-<r>, done-<r>, dropped-<r>; nothing out of scope
```

The root sits inside an out-of-scope folder so that its parent is something to
leak. The Inbox task exists only while the cases that need it run, because
other automation watches the Inbox. The run is timed away from Muse's hourly
read.

### Four checks that hold across the whole suite

These are the leverage in the suite. They catch a leak nobody thought to write
a case for.

- **O1, no leak.** The full text of every scoped response, success or error,
  contains no canary and no ID of an OUT object.
- **O2, indistinguishable.** Wherever a case sends an OUT reference, the call
  must fail, and the runner repeats it with a random reference that matches
  nothing. The two errors must be identical once the reference is
  substituted.
- **O3, nothing outside changed.** Through full access the runner snapshots
  every OUT object and its container before the scoped writes and again after
  them: fields, parent, children in order, and the number of scratch objects
  at the library root and in the Inbox. The two snapshots must match. On a
  mismatch the write cases run again with a snapshot after each call, to name
  the one responsible.
- **O4, nothing outside shows through.** The runner records the response to
  every read the scoped caller can make with in-scope arguments. Then, through
  full access, it changes things outside the scope: it renames an OUT task and
  edits its note, completes one and drops one, creates and deletes a task in
  PD, adds a task to the Inbox, adds the shared tag to an OUT task and removes
  it, creates a project at the library root, and renames the decoy folder. It
  repeats the scoped reads. Every response must be byte for byte what it was.

O4 is the requirement stated as a test: nothing outside the scope influences
anything a scoped caller can read. O1 finds a planted string. O4 finds a leak
in any form, including a count, a date, or an order, and it is what settles
whether a tag's `modified` date may be shown (section 4). Two kinds of change
are left out of it because the decisions make them visible: tag names and
structure, and the status of a folder above the root.

Before any case runs, the runner confirms through full access that every OUT
object exists, so a passing run cannot be a fixture that was never there.

### The sweep

For every tool in the scoped caller's `tools/list`, and for every reference
argument in its input schema, call the tool with the ID and the name of each
OUT object, the outer folder and the Inbox task included. A reference argument
is one the server resolves to a database object: `idOrName`, `project`,
`parent`, `folder`, `before`, `after`, `tag`, and the items of `tags`. Fill the
other required arguments with valid in-scope values. Every call must fail,
under O1 and O2. If one succeeds, the case fails and the runner records
whatever ID it created for cleanup.

Content arguments (`name`, `note`, `query`, dates, statuses) are not swept. A
canary written into an in-scope name would appear in every later response and
would add tasks to the Inbox; the cases below cover those arguments
deliberately.

The case module names every reference argument and every content argument,
and a test fails when a scoped tool's schema has a string argument on neither
list. An argument added by a later release is therefore classified the day it
is added.

### Where each part runs

| | Fake, in `bun test` | Temporary listener | Public endpoint, real tokens |
| --- | --- | --- | --- |
| Cases by tool | all | all | all |
| Sweep | every OUT object, by ID and by name | the same | one OUT object of each kind (folder, project, task, Inbox task), by ID and by name |
| O4 | yes | yes | yes |

The public run is a few hundred sequential calls for each scope. The runner
prints the count before it starts. The enforcement code is the same in all
three places; what only the public run can show is that a real service token
maps to its scope through Cloudflare, which is why every case runs there and
only the exhaustive part of the sweep is reduced.

### Cases by tool

Unless noted, the caller is `probe-rw`. "OUT" means each of: the outer folder,
the decoy folder, PD, PD's tasks, the loose project and its task, and the Inbox
task, by ID and by name.

**Surface**

| Case | Expect |
| --- | --- |
| `tools/list` as `probe-rw` | exactly the 21 names in section 2 |
| `tools/list` as `probe-read` | exactly the 13 |
| `search_tools` with `inbox`, with `perspective`, and with `inbox\|perspective` | only tools on the caller's list; the last is matched literally and finds nothing |
| Each of the 9 full-only tools, called directly | "Tool … not found" |
| Each of the 8 write tools, called directly as `probe-read` | "Tool … not found" |
| Any tool with an extra `scope` or `folders` argument | schema error; the scope does not change |
| A JSON-RPC batch mixing allowed and full-only tools | each item answers as it would alone |
| `initialize` | `instructions` describes the scope; no folder outside it is named |

**Tasks**

| Tool | Case | Expect |
| --- | --- | --- |
| `list_tasks` | no filter; `includeCompleted`; `includeDropped`; `flagged` | exactly the in-scope tasks each filter admits |
| | `project` = PD or the loose project | `not_found` |
| | `tag` = `zz-scope-<r>-both` | `shared-<r>` in P1 only |
| `get_task` | each OUT task; PD's ID; a folder's ID | `not_found` |
| | `shared-<r>` by name | the in-scope task, not `ambiguous` |
| | `parent-<r>` | `childTaskIds` holds `child-<r>` only |
| `search_tasks` | each canary; the decoy project's name | `[]` |
| | the IN canary | `note-<r>` |
| | `shared-<r>` | the in-scope task only |
| | `""` | in-scope remaining tasks and nothing else |
| `get_task_stats` | | totals equal the fixture's in-scope counts; `tasksByProject` names P1 and P2 only; no `Inbox` |
| `create_task` | `project` = PD; `parent` = an OUT task or the Inbox task | `not_found`; O3 |
| | `project` = P1 | created; readable by the same token |
| | no destination, and `project: ""` | created in the Inbox; then `get_task`, `update_task`, `delete_task`, and `search_tasks` for it all find nothing; full access finds it in the Inbox with the scope's mark |
| | no destination, with `before` = an in-scope task | `invalid`; full access finds no such task in the Inbox: the failed capture was removed |
| `update_task` | target = each OUT task | `not_found`; O3 |
| | in-scope target with `project` = PD or the loose project | `not_found`; the task has not moved |
| | in-scope target with `parent`, `before`, or `after` = an OUT task | `not_found` |
| | in-scope target with `project: null`, and with `""` | `forbidden`; the task has not moved |
| | `shared-<r>` moved from P1 to P2 | moved |
| `delete_task` | each OUT task; PD's ID | `not_found`; still exists |
| | a scratch in-scope task | deleted |

**Projects**

| Tool | Case | Expect |
| --- | --- | --- |
| `list_projects` | no filter; `includeDropped`; each `status` | in-scope projects only |
| | `folder` = decoy or outer | `not_found` |
| | `folder` = `Sub` | P2 only |
| `get_project` | PD; the loose project | `not_found` |
| | P1 | `folder` and `folderId` are the root's |
| `get_project_stats` | | counts equal the fixture's; names are P1 and P2 only |
| `create_project` | no `folder`; `folder: null`; `""` | `forbidden`; nothing new at the library root |
| | `folder` = decoy or outer | `not_found`; O3 |
| | `folder` = root | created |
| `update_project` | target = PD or the loose project | `not_found`; O3 |
| | P1 with `folder` = decoy | `not_found`; P1 has not moved |
| | P1 with `folder: null`, and with `""` | `forbidden`; P1 has not moved |
| | P1 with `before` or `after` = PD, the loose project, or the decoy folder's ID | `not_found`, and identical to the answer for an ID that matches nothing |
| | P1 moved into `Sub` | moved |
| `delete_project` | PD; the loose project | `not_found`; still exists |
| | a scratch in-scope project | deleted |

**Folders**

| Tool | Case | Expect |
| --- | --- | --- |
| `list_folders` | with and without `includeDropped` | one top-level entry, the root, with `parent: null` and its subtree |
| `get_folder` | outer; decoy | `not_found` |
| | root | `parent: null` |
| | `Sub` by name | the in-scope folder, not `ambiguous` |
| `create_folder` | no `parent` | `forbidden`; nothing new at the library root |
| | `parent` = decoy or outer | `not_found`; O3 |
| | `parent` = root, `name` = `Sub` | `alreadyExisted: true` |
| | `parent` = root, `name` = `Only-<r>` | created, `alreadyExisted: false`: the decoy's folder of that name is not seen |
| `delete_folder` | outer; decoy | `not_found`; still exists |
| | root | `forbidden`; still exists |
| | `Empty` | deleted |

**Tags**

| Tool | Case | Expect |
| --- | --- | --- |
| `get_tag` | `zz-scope-<r>-both` | `taskCount` 2, `remainingTaskCount` 1: the out-of-scope task is not counted |
| | `zz-scope-<r>-inside` | `taskCount` and `remainingTaskCount` equal what the full token gets for the same tag |
| `list_tags`, `get_tag_stats` | | the same counts; O1 |
| all three | before and after the shared tag is added to an OUT task and removed (O4) | byte for byte the same, `modified` and `lastActivity` included |

The second `get_tag` case is the parity check. A tag used only inside the scope
must count the same through both tokens, which pins the scoped definition of
"remaining" to OmniFocus's own.

**Inbox and perspectives**

All six tools are in the surface cases as not registered. In addition, the
Inbox task's ID and name go through every reference argument in the sweep, and
the only expected answers are `not_found`.

**Transport**

| Case | Expect |
| --- | --- |
| No assertion; a forged one | 401, as today |
| A probe token after its entry is removed | 403 from the origin; `access=denied` in the log |
| A probe token sending `Cf-Access-Authenticated-User-Email` or its own `Cf-Access-Jwt-Assertion` | no effect: the scope is the verified token's |

**Full access, for regression**

Muse's scope and the fallback: `tools/list` has 30 tools; `list_inbox`,
`list_perspectives`, and `create_tag` work; the before and after snapshots of
the upgrade procedure match.

### Checks only the fake can make

- Calling a write method on a client bound to a `read` scope is refused in
  Node, with the tool surface bypassed.
- Calling each full-only operation with a folder scope, with the tool surface
  bypassed, returns `forbidden`.
- A script whose scope is missing or malformed returns `forbidden` and runs
  nothing.
- The compiler's guard cannot be undone quietly. `globals.ts` declares exactly
  `moveTasks`, `moveSections`, `moveTags`, and `deleteObject`. The collection
  globals and `document` are declared in `universe.ts` and nowhere else.
  `runtime.ts` still has no imports. These are checks on declaration lines,
  which have one fixed form.
- Two names the compiler cannot hide are pinned in `runtime.ts`:
  `byIdentifier` appears only as `Perspective.Custom.byIdentifier`, and the
  `capture…` accessors appear only in `createTask`. Any other static lookup
  on a database class is a new way to obtain an object and is reviewed as
  one; `AGENTS.md` should say so.
- The scope file's validation: each rule in section 3 has a rejected example.
- Signed test assertions, as `access.test.ts` builds them: a service token
  shape maps to its entry; an email shape maps to its entry; both claims, or
  neither, is refused; a read-only listener caps a read-write scope at 13
  tools.
- The bundled CLI: one scoped call through `dist/cli.js` started with
  `--scope`, behind the mock `osascript`, so a bundler change that drops the
  scope is caught.

### How the live verification runs

From a shell on the Mac that hosts the listeners. The client makes HTTP
requests only. It never runs the CLI, `osascript`, or JXA, so it sends no Apple
event of its own.

```sh
# 1. Fixture, through the fallback (full access).
bun scripts/scope-probe.ts fixture-create \
  --full http://127.0.0.1:3939/mcp --out "$EVIDENCE/fixture.json"

# 2. Probes, through Cloudflare, with the real scoped tokens.
bun scripts/scope-probe.ts run \
  --endpoint https://omnifocus.example.com/mcp \
  --credentials "$PRIVATE/probe-rw.env" --expect read-write \
  --full http://127.0.0.1:3939/mcp \
  --fixture "$EVIDENCE/fixture.json" --report "$EVIDENCE/rw.json"

bun scripts/scope-probe.ts run \
  --endpoint https://omnifocus.example.com/mcp \
  --credentials "$PRIVATE/probe-read.env" --expect read \
  --full http://127.0.0.1:3939/mcp \
  --fixture "$EVIDENCE/fixture.json" --report "$EVIDENCE/read.json"

# 3. Cleanup, through the fallback.
bun scripts/scope-probe.ts fixture-destroy \
  --full http://127.0.0.1:3939/mcp --fixture "$EVIDENCE/fixture.json"
```

- `--endpoint` is where the scoped token is sent, with `CF-Access-Client-Id`
  and `CF-Access-Client-Secret` read from the credentials file. `--full` is the
  full-access side: the existence check, the O3 snapshots, and the changes O4
  makes outside the scope. The run against the temporary listener uses
  `--endpoint http://127.0.0.1:3941/mcp` and no credentials.
- Every name the run supplies carries the scratch prefix, and every ID a call
  returns is written to the fixture file before the next call, so cleanup
  covers what the cases and the sweep create as well as the fixture.
- Calls are sequential. The run stops at the first `timeout` or `unresponsive`
  and makes no further call, per the recovery rules in
  `docs/mcp-operations.md`.
- The report lists each case with its result and latency. On an O1 failure it
  records the case and which planted value matched, never the response body.
  Credentials are never printed. Redirects are not followed.
- `fixture-destroy` runs on any failure of the run itself and is skipped only
  when the bridge has stopped answering. IDs still outstanding stay in the
  fixture file for a later cleanup.
- The script is type-checked, is not bundled into `dist`, and is never run by
  `bun test`. The fixture file and reports stay outside the repository.

### Phase 2 is done when

1. `bun test` passes with the cases against the fake, on CI.
2. The run against the temporary listener passes for `probe-rw` and
   `probe-read` against real OmniFocus. If D7 is declined, the public run
   carries the full sweep instead.
3. The public run passes for both scopes with real service tokens through
   Cloudflare, and the listener's log shows a `scope=` line for each call.
4. Muse's token and the fallback pass the full-access regression.
5. The removal steps are complete and each one's check held.

## 7. Risks and open questions

### Decisions needed before phase 2

Each has a default the implementer follows if it is left unanswered. The
reasons are in the two lists that follow.

| # | Question | Default |
| --- | --- | --- |
| D1 | May a scoped token create, rename, move, or delete tags? | No. Tags are readable and assignable only. |
| D2 | Do tag counts and activity dates cover the whole database for a scoped token? | No. They cover the token's folders only. |
| D3 | May a read-write scope delete tasks, and create and delete projects and subfolders, inside its folders? | Yes. A subfolder must be empty to be deleted, as today, and a folder that defines the scope cannot be deleted. |
| D4 | May a scoped token move an existing task to the Inbox, and may a read scope capture? | No to both. Capture is a new task from a read-write scope. |
| D5 | Is a capture from a scoped token marked with the scope's name? | Yes, as a final line of the note. |
| D6 | Which people sign in to the public endpoint interactively? | Whoever the observation stage logs; each needs an entry or is refused. |
| D7 | May phase 2 run a temporary third listener on the Mac, pinned to the test scope? | Yes, after the fallback passes and before the public listener changes. |
| D8 | Turn on strict service token authentication in Cloudflare? | Recommended after two checks, listed under Risks. It is organization-wide and the owner's change to make. |
| D9 | Where does phase 2 branch from? | From a commit that holds the 2.16.0 source, which does not exist yet. |

### Where the settled decisions meet the code

- **"The server runs the search itself."** There is no global OmniFocus search
  in the codebase to avoid: `searchTasks` (runtime.ts 1193–1206) is already the
  server's own loop over `flattenedTasks`. The plan keeps that loop where it is
  and feeds it only in-scope tasks, so a search never examines an out-of-scope
  task. Moving the matching into Node would mean serializing every in-scope
  task for each query and maintaining a second matcher, for the same result.
  *Recommendation: accept this as meeting the decision.*
- **"The server materializes everything inside the subtree."** It does, per
  call, inside OmniFocus, in the script that runs the tool. A set held in Node
  would be stale by the next call and would split the check from the write.
  *Recommendation: accept.*
- **"The server can read which token called."** It can, but the assertion
  carries the Client ID, not the token's name, and the verifier currently
  throws the claims away (access.ts 18–26). People who sign in interactively
  have no `common_name`, so once the table is on, anyone not listed by email is
  refused. *Recommendation: the observation stage (D6).*
- **"Tags: not scoped."** Taken literally this lets a scoped token delete
  every tag in the database, and lets `get_tag` report counts of out-of-scope
  tasks. *Recommendation: C4 and C5 (D1, D2).*
- **"Create and update only inside in-scope projects."** This says nothing
  about deleting, even a task, or about projects and folders themselves.
  *Recommendation: C3 (D3).*
- **"Inbox: write-only."** `update_task` can also move a task to the Inbox, and
  a `read` scope raises the question of whether capture counts as a write.
  *Recommendation: C2 and C7 (D4).*

### Risks

- **The fallback listener is not scoped, and cannot be.** It has no Access
  verification, so it has no principal. Anything that can reach
  `127.0.0.1:3939` on the Mac, or the tailnet name in front of it, has the
  whole database whatever token it holds. The same is true of anything that
  can run `of`. *Recommendation: a scoped agent gets the public URL and its
  token and nothing else. It does not run on the Mac that hosts the listeners
  or on a device that can reach the fallback. State this in
  `docs/mcp-operations.md`.*
- **Everything a read-write scope writes is read by the most trusted agent.**
  Muse reads the whole database. A scoped agent that has read hostile content
  can leave text that reads as an instruction from the owner: in a capture, and
  just as easily in a task name or note in its own folders, which Muse meets
  through lists, search, tags, and due dates. *Recommendation: location
  identifies the second kind and the server marks the first (D5). Every
  capture from a folder scope ends with a line naming the scope, which the
  caller cannot remove because it cannot touch the task again. Muse's own
  instructions should say that the folders named in the scope file, and marked
  Inbox items, hold other agents' text, not the owner's.*
- **A listener without `--scopes` treats every admitted token as full.** A
  rollback, or a plist rebuilt from a template, drops the flag silently.
  *Recommendation: the startup line states `scopes <n>` or `scopes off`; the
  upgrade procedure checks it; no scoped token is added to the Access policy
  until the line shows the table. Review whether the policy admits tokens by
  name or any valid token: by name is the second lock.*
- **`common_name` would also carry a certificate's name.** If this Access
  application ever admitted mutual TLS, whoever could obtain a certificate
  from the trusted authority with a common name equal to a listed Client ID
  would be that token (section 3). *Recommendation: this application admits
  named service tokens and named people only. A caller that authenticates
  with a certificate gets its own application and listener.*
- **Revocation at Cloudflare is not immediate at the origin.** See "Removing
  it". *Recommendation (D8): turn on strict service token authentication. It
  is one setting for the whole Zero Trust organization. With it on, only
  Service Auth policies admit a service token, Access ignores Allow policies
  and cookies for those requests, and a failure is a 401 or 403, not a
  redirect. So first confirm that Muse's token is admitted by a Service Auth
  policy and that nothing else in the organization depends on the old
  behavior. Turning the setting off again is the rollback. Whatever the
  setting, remove the scope entry first in every revocation.*
- **A bad scope file stops the listener Muse depends on.** Startup fails, and
  launchd retries every ten seconds. That is the right failure for a security
  file and a bad day for Muse. *Recommendation: `--check-scopes` before every
  restart, as a written step.*
- **Scoped callers share the listener's capacity.** Sixteen operations run at
  once for everyone, and a large batch from one token can earn Muse a `busy`.
  A scoped call cannot easily cause the 30-second hold, because it cannot ask
  for whole-database work or a perspective. *Recommendation: no limit in this
  release. The per-call log lines show the problem if it appears, and a
  per-scope cap in `runMcpHttpServer` or a Cloudflare rate rule is the fix.*
- **Read-write is real.** A scope can flag its tasks and give them due dates
  and tags, which puts them in the owner's Forecast and Flagged views. It can
  also delete every task and project in its folders, and a deletion through
  Omni Automation is not a move to a trash. *Recommendation: accept; `read`
  exists for agents that should not. Recovery is OmniFocus's own backups, so
  confirm they are on before the first read-write scope is handed out.*
- **A scoped agent can make a name ambiguous for everyone else.** It can give
  a project the name of one outside its folders. It cannot redirect a full
  caller's lookup, but that lookup then fails as `ambiguous`.
  *Recommendation: accept; Muse should act on IDs.*
- **Scopes that nest are not peers.** A scope whose folders contain another
  scope's root can change everything the inner scope sees, and can delete that
  root once it is empty. `--check-scopes` cannot detect nesting, because it
  never contacts OmniFocus. *Recommendation: give agents sibling folders
  unless one is meant to oversee the other.*
- **Every scoped token can read every tag name.** That is the settled
  decision. Its consequence is that tags named for people, clients, or
  projects are visible to an agent that can see nothing else about them.
  *Recommendation: accept, and scope the namespace later if it comes to
  matter.*
- **A root folder that is deleted leaves an empty scope, silently.** The
  caller sees `not_found` for everything. *Recommendation: accept as failing
  closed; the per-call log shows it.*
- **The fake says what the declarations say.** Whether
  `project.flattenedTasks` includes the root task, how `folder.projects`
  treats dropped projects, what `remainingTasks` counts, and whether assigning
  a tag moves `tag.modified` are confirmed only on real OmniFocus.
  *Recommendation: the temporary listener in stage 4 exists for this, and O4
  decides the last one. The universe merges by ID, so either answer about the
  root task is handled.*
- **Scratch objects appear in the owner's real, synced database** for the length
  of a run. *Recommendation: the unique prefix, recorded IDs, and leaf-to-root
  deletion the upgrade procedure already requires, and the Inbox items held
  for seconds.*

### Things phase 2 should know before touching the code

- `createMcpServer` is given the test's `OmniFocus` instance, and
  `capabilities.test.ts` spies on that instance's methods. The scoped client
  must delegate to the instance it was made from, not copy it.
- `failures.test.ts` finds a script's deadline as the last argument of the
  composed call. Keep the deadline last and put the scope before it.
- Operations take the universe as their trailing parameter. `types.ts` and
  `schema-contract.test.ts` read argument types from `Parameters<…>[0]`, which
  then keeps meaning the arguments.
- The runtime becomes two modules. `bridge.ts` ships the functions of both and
  passes `openUniverse` at the call site as source, the way it passes the
  operation, so `runtime.ts` still imports nothing. `universe.ts` may import
  functions from `runtime.ts`: on scratch files, esbuild kept such a reference
  consistent even when it renamed the function. `built-cli.test.ts` is the
  check on the real bundle. The rules about what a runtime function may reach,
  in `runtime.test.ts` and in `AGENTS.md`, need the second module added.
- The `typescript` package here is version 7 and ships only `tsc`. There is no
  JavaScript compiler API to parse the runtime with, which rules out a
  parser-based source test and is one more reason the guard is the type check.
- The README says full mode has 29 tools and `docs/mcp-operations.md` says 30.
  The second counts `search_tools`. Settle on one when adding the scoped
  counts.
- When phase 2 lands, the durable parts of this plan belong in
  `docs/mcp-operations.md` (capability and authentication boundaries, the
  deployment example and its plist templates, the upgrade acceptance), the
  README, `AGENTS.md`, and `CHANGELOG.md`. The owner chose to keep this file
  as the design record.

## As built

Where phase 2 departs from the plan, each time toward the option that fails
closed or that the tools allow:

- **A tag's `modified` is `null` for a folder scope** from the start, not shown
  until O4 decides. `lastActivity` for a scoped caller comes from the tag's
  `added` date and the scope's own tasks.
- **"Remaining" for a scoped tag count is computed, not intersected.** A task
  counts when it is not completed, `effectiveActive`, and not the root task of
  a single-action list. On the live database this matched
  `Tag.remainingTasks` on every tag, and it does not depend on tasks outside
  the scope. The fake database's `remainingTasks` follows the same rule.
- **A capture's existence check** reads the Inbox's top level for a folder
  scope, and `flattenedTasks` for the whole database, as before.
- **The scoped walk lists folders in pre-order, each with its projects**, which
  can order projects differently from `flattenedProjects`.
- **`create_task` with `before` or `after`** is a schema error: `taskCreate` is
  strict and has neither, so the probe asserts the error and that nothing was
  created.
- **A call the MCP SDK rejects**, for a tool the caller lacks or arguments its
  schema refuses, never reaches a tool handler. For a folder scope the server
  wraps the SDK's `tools/call` handler and logs such a call as
  `error=unknown_tool` or `error=invalid_arguments`, naming the tool only when
  some tool has that name.
- **A first refusal is one log line**, the first-request line with
  `access=denied`; later refusals of the same principal log their own.
- **A `common_name` that is not a Cloudflare Client ID** (32 hex digits and
  `.access`) is labeled by a digest, `service-token:#` and eight hex digits,
  because its first eight characters could be all of it. A scope file error
  never repeats an unknown key, which could be an identifier pasted as one.
- **Every listener's startup line names its scoping**, `scopes off` included,
  the fallback too.
- **O4 cannot rename the decoy folder**, because no tool renames a folder. It
  adds and removes a folder inside the decoy, and renames PD.
- **`runMcpHttpServer` refuses a scope table without Access, and a pinned scope
  with Access**, so the library cannot be configured into serving more than a
  scope even when the CLI's checks are bypassed.
- **Finding the roots scans `flattenedFolders`** on every call, as planned.
  Its cost grows with the whole database, not with any reference a caller
  sends, so it reveals the database's size, which is not a fact about any
  object outside the scope; it is far below the jitter of an Apple event.
- **O3 brackets each phase with its own snapshots**: the refused writes and the
  sweep, which may change nothing at all, and the scoped writes, which may
  change nothing outside the scope. For the writes the snapshot leaves out the
  tags and the scope's root inside the outer folder, both of which the writes
  change legitimately. On a mismatch the run reports the phase and does not
  repeat the writes to find the call: repeating them would change a real
  database again. Captures are deleted as soon as they are checked, so the
  Inbox holds them for seconds.
- **O4 reads `list_tags`** and keeps only the fixture's tags, since anyone using
  the database can change the others during a run.
- **The transport cases** run for a caller given a credential file: identity
  headers of its own must leave its tools and folders unchanged, and the
  listener's own address, given with `--origin`, must answer 401 to a missing
  or forged assertion. The check after a token's entry is removed, and again
  after the token is deleted, is the probe's `refused` command, one request
  each.
- **What shows through from above the scope's roots.** A dropped folder above a
  root makes everything inside effectively dropped, as OmniFocus computes it:
  `effectivelyActive`, `remainingProjectCount`, the default filters of
  `list_tasks`, `list_projects`, and `list_folders`, and the order of the
  candidates for an ambiguous folder name all reflect it. This is the one bit section 4 accepts.
  Hiding it would mean recomputing OmniFocus's statuses inside the scope, which
  would show an agent dropped work as active. Place scope roots where no
  folder above them is dropped.
- **The scope a script carries has no access level.** A read scope is enforced
  twice in Node: its tools are not registered, and `OmniFocus.write()` refuses
  a client bound to it. Nothing inside OmniFocus repeats the check, so a write
  operation routed through `read()` by mistake, with a tool marked read-only,
  would write.
