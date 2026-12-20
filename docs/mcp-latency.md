# MCP latency in v4.0.1

The December 19–20, 2026 investigation found two macOS metadata lookups that
added 11.86 seconds per database call. [PR #91](https://github.com/stephendolan/omnifocus-cli/pull/91)
removed both. Four of seven external medians met the 1,200 ms and 10× targets.
Inbox reads and task statistics missed both targets.

## Production measurements

All durations are milliseconds. The first two columns use the authenticated
VM wrapper through Cloudflare. The baseline is the reported v4.0.0 time per
tool. The v4.0.1 median covers three runs per tool. The summaries contain
insufficient data for external p95 or independent verification of baseline
medians. The last two columns cover a separate localhost acceptance run with
20 warm calls per tool and nearest-rank p95.

| Tool | VM before | VM after | Speedup | Local median | Local p95 |
|---|---:|---:|---:|---:|---:|
| `get_task` | 11,530 | 376 | 30.7× | 126 | 158 |
| `update_task` | 10,950 | 384 | 28.5× | 114 | 130 |
| `list_tasks` | 11,300 | 571 | 19.8× | 441 | 452 |
| `list_tags` | 11,480 | 1,000 | 11.5× | 217 | 219 |
| `get_inbox_count` | 11,670 | 1,320 | 8.8× | 249 | 273 |
| `list_inbox` | 13,110 | 1,455 | 9.0× | 273 | 285 |
| `get_task_stats` | 14,130 | 2,093 | 6.8× | 428 | 457 |

The December 14 wrapper medians were 440 ms for `get_task`, 394 for
`update_task`, 503 for `list_tags`, 509 for `get_inbox_count` and 627 for
`list_inbox`. Only the two single-task operations regained those times.

## Where the 12 seconds went

A warm v4.0.0 localhost count spent 2.35 ms in MCP and 12,372 ms in the
bridge, including 845 ms in OmniFocus. During seven seconds of sampling,
586 of 588 bridge main-thread samples were in `getattrlist`. The OmniFocus
main thread was idle throughout the overlapping sample.

With no Apple event sent, app display-name lookup took 5,858 ms and scripting
definition discovery took 6,002 ms. Querying effective access rights
(`ATTR_CMN_USERACCESS`) on the app bundle alone took 5,919 ms. Reading the
dictionary file directly took 0.18 ms. Listener logs show the delay by
v2.20.0. The reason macOS began delaying that attribute remains unknown.

The bridge sends the `OFOC/OFEJ` command defined in OmniFocus.sdef to the
bundle descriptor already checked by permission preflight. This skips JXA
application discovery for all 37 database tools. `search_tools` stays local.
Native event timeouts enter the existing execution gate. The process timeout,
in-app deadline, write verification and HTTP authentication remain in place.

## Why the local and external numbers differ

A follow-up on v4.0.1 repeated the same four reads in sequence for five
rounds through a signed-in browser on the public endpoint, then five rounds
on localhost. These are separate measurements from the VM benchmark.
Each column is a median. The `omni` timer measures the operation inside
OmniFocus and is included in the corresponding elapsed time.

| Tool | Initial local `omni` | Public elapsed | Public `omni` | Local elapsed | Local `omni` |
|---|---:|---:|---:|---:|---:|
| `get_inbox_count` | 151 | 1,174 | 940 | 1,231 | 1,014 |
| `list_inbox` | 156 | 1,260 | 1,019 | 1,252 | 1,038 |
| `get_task_stats` | 313 | 2,204 | 1,966 | 2,077 | 1,874 |
| `list_tags` | 100 | 880 | 629 | 890 | 687 |

Both routes reproduced the slower operations. For example, task statistics
alone took 1,874 ms inside OmniFocus on localhost. Across the public reads,
origin authentication plus MCP handling stayed below 5 ms per call. Per-tool
medians of `bridge - omni` ranged from 196 to 204 ms. Browser elapsed time
minus server `total` had medians of 28–54 ms. Subtracting the earlier local times
from the VM results would count changes in OmniFocus execution time as
network overhead. The VM summaries alone cannot isolate transport costs.
The cause of the variation inside OmniFocus remains open.

## Verification and follow-up

All 227 offline tests passed. Both listeners run the same SHA-512-verified
[v4.0.1 release](https://github.com/stephendolan/omnifocus-cli/releases/tag/v4.0.1)
with unchanged launcher configurations and all 38 tool definitions intact.
Authenticated public reads succeeded. The public endpoint rejected missing
credentials and the origin rejected missing and forged assertions with 401.
The fallback tour verified task hierarchy, Unicode note updates and lifecycle
transitions. Both tasks, the project, tag and folder returned `not_found`
after deletion by ID.

To investigate the remaining variability, retain per-call wall times and
`Server-Timing` from the wrapper (`OF_MCP_TIMING=1`) alongside interleaved
localhost reads. Keep arguments and call order comparable. Collect at least
20 warm samples per tool and report median and nearest-rank p95 for each
route. Sample OmniFocus during both fast and slow collection reads to find
what changes inside the app. Use only the approved listeners for live calls.
