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
import { fail, holdsId, isProjectRoot, noteText, type Scope, type Universe } from './runtime.js';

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
  if (isFolderScope(scope)) return folderUniverse(scope);
  return fail('forbidden', 'The request carries no valid scope; nothing was run');
}

export function isWholeScope(scope: unknown): scope is { whole: true } {
  return (
    typeof scope === 'object' &&
    scope !== null &&
    Object.keys(scope).length === 1 &&
    (scope as { whole?: unknown }).whole === true
  );
}

export function isFolderScope(scope: unknown): scope is { name: string; folders: string[] } {
  if (typeof scope !== 'object' || scope === null) return false;
  const { name, folders: ids } = scope as { name?: unknown; folders?: unknown };
  return (
    Object.keys(scope).length === 2 &&
    typeof name === 'string' &&
    /^[a-z0-9-]+$/.test(name) &&
    Array.isArray(ids) &&
    ids.every((id) => typeof id === 'string' && id !== '')
  );
}

/** The whole database. Each accessor reads OmniFocus when it is called. */
export function wholeUniverse(): Universe {
  return {
    tasks: () => flattenedTasks,
    taskCandidates(reference) {
      const task = Task.byIdentifier(reference);
      return task && task.id.primaryKey === reference ? [task] : flattenedTasks;
    },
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

/**
 * The scope's folders, every folder and project beneath them at any depth, and
 * those projects' tasks. Nothing else exists here: an object outside is absent
 * from every collection, so it is not found the way a missing one is not
 * found. The Inbox, the library root, and perspectives are refused, except
 * that a new task without a destination may be captured into the Inbox with
 * the scope's mark. Tags are shared by name with the whole database; only the
 * scope's own tasks count toward them.
 *
 * The roots are found once, when the universe opens. Everything beneath them
 * is read when an accessor is called, so a check that follows a write sees the
 * write.
 */
export function folderUniverse(scope: { name: string; folders: string[] }): Universe {
  const roots = scopeRoots(scope.folders);
  const tops = roots.filter((root) => !hasAncestorIn(root, roots));
  const refuse = (message: string): never => fail('forbidden', message);

  function scopedFolders(): Folder[] {
    const result: Folder[] = [];
    const visit = (folder: Folder) => {
      result.push(folder);
      for (const child of folder.folders) visit(child);
    };
    for (const top of tops) visit(top);
    return result;
  }

  function scopedProjects(): Project[] {
    return scopedFolders().flatMap((folder) => Array.from(folder.projects));
  }

  function scopedTasks(): Task[] {
    const seen = new Set<string>();
    const result: Task[] = [];
    for (const project of scopedProjects()) {
      for (const task of [project.task, ...project.flattenedTasks]) {
        if (seen.has(task.id.primaryKey)) continue;
        seen.add(task.id.primaryKey);
        result.push(task);
      }
    }
    return result;
  }

  // Tag counts are read only by operations that write nothing, so the scope's
  // tasks are indexed by tag once per call instead of once per tag.
  let tagged: Map<string, Task[]> | null = null;
  function tasksCarrying(tag: Tag): Task[] {
    if (!tagged) {
      const index = new Map<string, Task[]>();
      for (const task of scopedTasks()) {
        for (const carried of task.tags) {
          const list = index.get(carried.id.primaryKey);
          if (list) list.push(task);
          else index.set(carried.id.primaryKey, [task]);
        }
      }
      tagged = index;
    }
    return tagged.get(tag.id.primaryKey) ?? [];
  }

  return {
    tasks: scopedTasks,
    taskCandidates: scopedTasks,
    projects: scopedProjects,
    folders: scopedFolders,
    topFolders: () => tops.slice(),
    parentOf: (folder) => (holdsId(tops, folder.id.primaryKey) ? null : folder.parent),
    isRoot: (folder) => holdsId(roots, folder.id.primaryKey),
    tags: () => flattenedTags,
    topTags: () => tags,
    tasksTagged: (tag, remainingOnly) => {
      const carrying = tasksCarrying(tag);
      return remainingOnly ? carrying.filter(remainsForTag) : carrying;
    },
    tagModified: () => null,
    inbox: () => refuse('The Inbox is outside this scope; it only accepts new tasks'),
    library: () => refuse('The library root is outside this scope; choose a folder inside it'),
    captureEnding: () => inbox.ending,
    captureNote: (note) => {
      const mark = `Captured through scope ${scope.name}.`;
      const text = note === undefined ? '' : noteText(note);
      return text ? `${text}\n${mark}` : mark;
    },
    captureExists: (id) => holdsId(inbox, id),
    document: () => refuse('Perspectives are outside this scope'),
    requireWhole: () => refuse('This operation needs the whole database, not a scope'),
  };
}

/** The folders a scope names that exist, once each, in the order the scope lists them. */
export function scopeRoots(ids: string[]): Folder[] {
  const all = flattenedFolders;
  const roots: Folder[] = [];
  for (const id of ids) {
    const folder = all.find((candidate) => candidate.id.primaryKey === id);
    if (folder && !holdsId(roots, id)) roots.push(folder);
  }
  return roots;
}

export function hasAncestorIn(folder: Folder, candidates: Folder[]): boolean {
  for (let current = folder.parent; current; current = current.parent) {
    if (holdsId(candidates, current.id.primaryKey)) return true;
  }
  return false;
}

/**
 * Whether a task counts as remaining for a tag, as Tag.remainingTasks counts
 * it: not completed, not dropped or inside something dropped, and not the root
 * task of a single-action list. Live OmniFocus matched this on every tag.
 */
export function remainsForTag(task: Task): boolean {
  if (task.completed || !task.effectiveActive) return false;
  return !(isProjectRoot(task) && task.containingProject?.containsSingletonActions);
}
