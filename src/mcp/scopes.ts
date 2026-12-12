import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { JWTPayload } from 'jose';
import { z } from 'zod';
import { OmniFocusCliError } from '../lib/errors.js';
import type { AccessScope } from '../lib/scope.js';

/**
 * Who a verified Cloudflare Access assertion names. A service token carries
 * its Client ID in `common_name`; a person who signs in carries `email`.
 */
export type Principal =
  | { kind: 'service-token'; clientId: string }
  | { kind: 'user'; email: string };

function present(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** An assertion with both identity claims, or neither, names nobody. */
export function principalOf(claims: JWTPayload): Principal | null {
  const clientId = present(claims.common_name);
  const email = present(claims.email);
  if (clientId && !email) return { kind: 'service-token', clientId };
  if (email && !clientId) return { kind: 'user', email: email.toLowerCase() };
  return null;
}

// The form of a Client ID Cloudflare issues, of which eight characters are a small part.
const CLIENT_ID = /^[0-9a-f]{32}\.access$/;

const digest = (identifier: string) =>
  createHash('sha256').update(identifier).digest('hex').slice(0, 8);

/**
 * How the log and `--check-scopes` name a principal without holding a full
 * identifier: a service token by the first eight characters of its Client ID,
 * and a person by the first eight hex digits of the SHA-256 of their email.
 * A `common_name` in any other form, such as a short certificate name, is
 * labeled by its digest after `#`, since its first characters could be all of it.
 */
export function principalLabel(principal: Principal | null): string {
  if (!principal) return 'unidentified';
  if (principal.kind === 'user') return `user:${digest(principal.email)}`;
  return CLIENT_ID.test(principal.clientId)
    ? `service-token:${principal.clientId.slice(0, 8)}`
    : `service-token:#${digest(principal.clientId)}`;
}

const entrySchema = z.strictObject({
  name: z.string().regex(/^[a-z0-9-]+$/, 'must be lowercase letters, digits, and hyphens'),
  serviceToken: z
    .string()
    .regex(/^\S+\.access$/, 'must be a service token Client ID, which ends in .access')
    .optional(),
  email: z.email('must be an email address').optional(),
  access: z.enum(['full', 'read', 'read-write']),
  folders: z.array(z.string().min(1, 'must be a folder ID')).optional(),
});

const fileSchema = z.strictObject({ scopes: z.array(z.unknown()) });

export interface ScopeEntry {
  scope: AccessScope;
  principal: Principal | null;
}

export interface ScopeTable {
  entries: ScopeEntry[];
  /** The scope of the entry that names a principal, if one does. */
  scopeOf(principal: Principal | null): AccessScope | undefined;
  /** The scope of the entry with a name, for a listener pinned to it. */
  named(name: string): AccessScope | undefined;
}

class ScopeFileError extends Error {}

function samePrincipal(a: Principal | null, b: Principal | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  return a.kind === 'service-token'
    ? a.clientId === (b as typeof a).clientId
    : a.email === (b as typeof a).email;
}

/**
 * Reads a scope file. Every rule is checked before anything is used, and an
 * error names the entry by position and name but never repeats an identifier,
 * which could be a secret pasted into the wrong field.
 */
export function parseScopeTable(text: string): ScopeTable {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // JSON.parse quotes the input it rejects, so its message is not repeated.
    throw new ScopeFileError('is not valid JSON');
  }
  const file = fileSchema.safeParse(data);
  if (!file.success) {
    throw new ScopeFileError(
      `must be an object with a "scopes" array: ${describe(file.error, 'scopes')}`
    );
  }

  const entries: ScopeEntry[] = [];
  file.data.scopes.forEach((raw, index) => {
    const name = (raw as { name?: unknown } | null)?.name;
    const label = `scopes[${index}]${typeof name === 'string' && /^[a-z0-9-]+$/.test(name) ? ` (${name})` : ''}`;
    const parsed = entrySchema.safeParse(raw);
    if (!parsed.success) {
      throw new ScopeFileError(
        `${label}: ${describe(parsed.error, 'name, serviceToken, email, access, and folders')}`
      );
    }
    const entry = parsed.data;
    if (entry.serviceToken !== undefined && entry.email !== undefined) {
      throw new ScopeFileError(
        `${label}: has both serviceToken and email; an entry names one caller`
      );
    }
    if (entry.access === 'full' && entry.folders !== undefined) {
      throw new ScopeFileError(`${label}: folders is not allowed with access full`);
    }
    if (entry.access !== 'full' && !entry.folders?.length) {
      throw new ScopeFileError(
        `${label}: access ${entry.access} needs at least one folder ID in folders`
      );
    }
    const principal: Principal | null =
      entry.serviceToken !== undefined
        ? { kind: 'service-token', clientId: entry.serviceToken }
        : entry.email !== undefined
          ? { kind: 'user', email: entry.email.toLowerCase() }
          : null;
    const earlier = entries.findIndex(
      (other) => other.scope.name === entry.name || samePrincipal(other.principal, principal)
    );
    if (earlier !== -1) {
      const what = entries[earlier].scope.name === entry.name ? 'its name' : 'its caller';
      throw new ScopeFileError(`${label}: ${what} is already used by scopes[${earlier}]`);
    }
    const scope: AccessScope =
      entry.access === 'full'
        ? { name: entry.name, access: 'full' }
        : { name: entry.name, access: entry.access, folders: [...(entry.folders ?? [])] };
    entries.push({ scope, principal });
  });

  return {
    entries,
    scopeOf: (principal) =>
      entries.find((entry) => samePrincipal(entry.principal, principal))?.scope,
    named: (name) => entries.find((entry) => entry.scope.name === name)?.scope,
  };
}

function describe(error: z.ZodError, keys: string): string {
  return error.issues
    .map((issue) => {
      // An unknown key is not repeated: an identifier or a secret pasted as a key would be.
      const message =
        issue.code === 'unrecognized_keys' ? `has a key other than ${keys}` : issue.message;
      return issue.path.length ? `${issue.path.join('.')} ${message}` : message;
    })
    .join('; ');
}

export function loadScopeTable(path: string): ScopeTable {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new OmniFocusCliError(`Scope file cannot be read: ${path}`, 400);
  }
  try {
    return parseScopeTable(text);
  } catch (error) {
    if (error instanceof ScopeFileError)
      throw new OmniFocusCliError(`Scope file ${path} ${error.message}`, 400);
    throw error;
  }
}

/** What `--check-scopes` prints: enough to match each entry to its log lines, and no identifier. */
export function summarizeScopeTable(table: ScopeTable) {
  return {
    scopes: table.entries.map(({ scope, principal }) => ({
      name: scope.name,
      access: scope.access,
      folders: scope.access === 'full' ? 0 : scope.folders.length,
      principal: principal ? principalLabel(principal) : null,
    })),
  };
}

export type Authorization = { allowed: true; scope?: AccessScope } | { allowed: false };

/**
 * The only place a principal becomes a scope. Without a table, every verified
 * caller keeps the listener's mode over the whole database, as before scopes
 * existed. With one, a caller the table does not name is refused.
 *
 * The first request from each principal is logged with the names of the
 * claims its assertion carried, never their values, and every refusal is
 * logged once: a first refusal by that line, a later one by its own.
 */
export function createAuthorizer(
  table: ScopeTable | undefined,
  log: (message: string) => void = () => {}
) {
  const seen = new Set<string>();
  return (claims: JWTPayload): Authorization => {
    const principal = principalOf(claims);
    const label = principalLabel(principal);
    const scope = table?.scopeOf(principal);
    const allowed = !table || scope !== undefined;
    const claimNames = Object.keys(claims).sort().join(',');
    const key = principal
      ? `${principal.kind}:${principal.kind === 'user' ? principal.email : principal.clientId}`
      : `unidentified:${claimNames}`;
    const first = !seen.has(key);
    if (first) {
      seen.add(key);
      const scopeName = table ? (scope?.name ?? 'none') : 'off';
      const access = allowed ? (scope?.access ?? 'full') : 'denied';
      log(`access principal=${label} scope=${scopeName} access=${access} claims=${claimNames}`);
    }
    if (!allowed) {
      if (!first) log(`access=denied principal=${label}`);
      return { allowed: false };
    }
    return { allowed: true, scope };
  };
}
