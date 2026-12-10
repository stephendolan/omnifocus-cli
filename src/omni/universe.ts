/**
 * Builds the universe an operation runs against: the one object through which
 * runtime.ts reaches folders, projects, tasks, tags, the Inbox, and the
 * library. This is the only module that names those collections. They are
 * declared here, not globally, so `tsc -p src/omni` rejects a read of one
 * anywhere else.
 *
 * Like runtime.ts, every function here runs inside OmniFocus as its own source
 * text. It can use its parameters, functions exported from this module or from
 * runtime.ts, Omni Automation globals, and ECMAScript built-ins.
 */
import { fail, type Scope, type Universe } from './runtime.js';

declare const flattenedTasks: Database['flattenedTasks'];
declare const flattenedProjects: Database['flattenedProjects'];
declare const flattenedFolders: Database['flattenedFolders'];
declare const flattenedTags: Database['flattenedTags'];
declare const folders: Database['folders'];
declare const tags: Database['tags'];
declare const inbox: Database['inbox'];
declare const library: Database['library'];
declare const document: Database['document'];

/** Opens the universe a scope allows. A scope of any other shape runs nothing. */
export function openUniverse(scope: Scope): Universe {
  if (isWholeScope(scope)) return wholeUniverse();
  return fail('invalid', 'The request carries no valid scope; nothing was run');
}

export function isWholeScope(scope: unknown): scope is { whole: true } {
  return (
    typeof scope === 'object' &&
    scope !== null &&
    Object.keys(scope).length === 1 &&
    (scope as { whole?: unknown }).whole === true
  );
}

/** The whole database. Each accessor reads OmniFocus when it is called. */
export function wholeUniverse(): Universe {
  return {
    tasks: () => flattenedTasks,
    projects: () => flattenedProjects,
    folders: () => flattenedFolders,
    topFolders: () => folders,
    parentOf: (folder) => folder.parent,
    isRoot: () => false,
    tags: () => flattenedTags,
    topTags: () => tags,
    tasksTagged: (tag, remainingOnly) => (remainingOnly ? tag.remainingTasks : tag.tasks),
    tagModified: (tag) => tag.modified,
    inbox: () => inbox,
    library: () => library,
    captureEnding: () => inbox.ending,
    captureNote: (note) => note,
    captureExists: (id) => flattenedTasks.some((task) => task.id.primaryKey === id),
    document: () => document,
    requireWhole() {},
  };
}
