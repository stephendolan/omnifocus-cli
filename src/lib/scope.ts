import type { Scope } from '../omni/runtime.js';

/**
 * What one caller may reach: the whole database, or a set of folders by ID
 * that it may read, or read and change. `name` is the scope's entry in the
 * scope file, which the log and the mark on an Inbox capture show.
 */
export type AccessScope =
  | { name: string; access: 'full' }
  | { name: string; access: 'read' | 'read-write'; folders: string[] };

export type FolderScope = Extract<AccessScope, { folders: string[] }>;

export function isFolderScope(scope: AccessScope | undefined): scope is FolderScope {
  return scope !== undefined && scope.access !== 'full';
}

/** The part of a scope a script carries into OmniFocus. */
export function scriptScope(scope: AccessScope): Scope {
  return isFolderScope(scope) ? { name: scope.name, folders: [...scope.folders] } : { whole: true };
}
