import { isFolderScope, type AccessScope } from '../lib/scope.js';

export type CapabilityMode = 'full' | 'read-only';

/**
 * Whether a tool is registered for a caller. The listener's mode applies first:
 * read-only mode registers a tool only when the tool declares itself safe for
 * it. A caller limited to folders then gets only the tools that work inside
 * folders, and of those only the read-only ones unless its scope is read-write.
 */
export function isAvailable(
  tool: { readOnly: boolean; scoped: boolean },
  mode: CapabilityMode,
  scope?: AccessScope
): boolean {
  if (mode !== 'full' && !tool.readOnly) return false;
  if (!isFolderScope(scope)) return true;
  return tool.scoped && (tool.readOnly || scope.access === 'read-write');
}
