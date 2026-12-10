import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createAuthorizer,
  loadScopeTable,
  parseScopeTable,
  principalLabel,
  principalOf,
  summarizeScopeTable,
  type ScopeTable,
} from '../scopes.js';

const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90.access';
const OTHER_TOKEN = 'ffeeddccbbaa99887766554433221100.access';
const EMAIL = 'Person@Example.com';
const UNLISTED = 'b0b0b0b0c1c1c1c1d2d2d2d2e3e3e3e3.access';

const table = (scopes: unknown[]) => JSON.stringify({ scopes });
const entries = {
  muse: { name: 'muse', serviceToken: TOKEN, access: 'full' },
  writer: { name: 'writer', serviceToken: OTHER_TOKEN, access: 'read-write', folders: ['f1'] },
  reader: { name: 'reader', email: EMAIL, access: 'read', folders: ['f1', 'f2'] },
};

function rejection(text: string): string {
  try {
    parseScopeTable(text);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('The scope file was accepted');
}

describe('scope file', () => {
  it('maps each caller to its entry, matching email without regard to case', () => {
    const scopes = parseScopeTable(table(Object.values(entries)));
    expect(scopes.scopeOf({ kind: 'service-token', clientId: TOKEN })).toEqual({
      name: 'muse',
      access: 'full',
    });
    expect(scopes.scopeOf({ kind: 'service-token', clientId: OTHER_TOKEN })).toEqual({
      name: 'writer',
      access: 'read-write',
      folders: ['f1'],
    });
    expect(scopes.scopeOf({ kind: 'user', email: 'person@example.com' })).toEqual({
      name: 'reader',
      access: 'read',
      folders: ['f1', 'f2'],
    });
    expect(scopes.scopeOf({ kind: 'service-token', clientId: 'unlisted.access' })).toBeUndefined();
    expect(scopes.scopeOf({ kind: 'user', email: TOKEN })).toBeUndefined();
    expect(scopes.scopeOf(null)).toBeUndefined();
    expect(scopes.named('reader')?.access).toBe('read');
    expect(scopes.named('nobody')).toBeUndefined();
  });

  it('accepts an entry that names no caller, for a listener pinned with --scope', () => {
    const scopes = parseScopeTable(
      table([{ name: 'probe', access: 'read-write', folders: ['f1'] }])
    );
    expect(scopes.named('probe')).toEqual({ name: 'probe', access: 'read-write', folders: ['f1'] });
    expect(scopes.scopeOf(null)).toBeUndefined();
  });

  const secret = 'a-client-secret-pasted-by-mistake';
  const cases: Array<[string, string, string]> = [
    ['invalid JSON', `{"scopes": [${secret}]`, 'is not valid JSON'],
    [
      'a file without scopes',
      JSON.stringify({ entries: [] }),
      'must be an object with a "scopes" array',
    ],
    [
      'a top-level key besides scopes',
      JSON.stringify({ scopes: [], note: secret }),
      'must be an object with a "scopes" array',
    ],
    [
      'an unknown entry key',
      table([{ ...entries.muse, secret }]),
      'scopes[0] (muse): has a key other than name, serviceToken, email, access, and folders',
    ],
    [
      'an identifier pasted as a key',
      table([{ ...entries.muse, [secret]: true, [TOKEN]: 'x' }]),
      'scopes[0] (muse): has a key other than name, serviceToken, email, access, and folders',
    ],
    [
      'an identifier pasted as a top-level key',
      JSON.stringify({ scopes: [], [secret]: 1 }),
      'must be an object with a "scopes" array: has a key other than scopes',
    ],
    [
      'a name outside lowercase letters, digits, and hyphens',
      table([{ ...entries.muse, name: 'Muse Token' }]),
      'scopes[0]: name must be lowercase letters, digits, and hyphens',
    ],
    [
      'a serviceToken that is not a Client ID',
      table([{ ...entries.muse, serviceToken: secret }]),
      'scopes[0] (muse): serviceToken must be a service token Client ID, which ends in .access',
    ],
    [
      'an email that is not an address',
      table([{ ...entries.reader, email: secret }]),
      'scopes[0] (reader): email must be an email address',
    ],
    [
      'an unknown access',
      table([{ ...entries.muse, access: 'admin' }]),
      'scopes[0] (muse): access ',
    ],
    [
      'both serviceToken and email',
      table([{ ...entries.writer, email: EMAIL }]),
      'scopes[0] (writer): has both serviceToken and email; an entry names one caller',
    ],
    [
      'folders with full access',
      table([{ ...entries.muse, folders: ['f1'] }]),
      'scopes[0] (muse): folders is not allowed with access full',
    ],
    [
      'read access without folders',
      table([{ name: 'reader', email: EMAIL, access: 'read' }]),
      'scopes[0] (reader): access read needs at least one folder ID in folders',
    ],
    [
      'read-write access with an empty folder list',
      table([{ ...entries.writer, folders: [] }]),
      'scopes[0] (writer): access read-write needs at least one folder ID in folders',
    ],
    [
      'an empty folder ID',
      table([{ ...entries.writer, folders: [''] }]),
      'scopes[0] (writer): folders.0 must be a folder ID',
    ],
    [
      'a repeated name',
      table([entries.muse, { ...entries.writer, name: 'muse' }]),
      'scopes[1] (muse): its name is already used by scopes[0]',
    ],
    [
      'a repeated service token',
      table([entries.muse, { ...entries.writer, serviceToken: TOKEN }]),
      'scopes[1] (writer): its caller is already used by scopes[0]',
    ],
    [
      'a repeated email in another case',
      table([entries.reader, { ...entries.reader, name: 'again', email: EMAIL.toLowerCase() }]),
      'scopes[1] (again): its caller is already used by scopes[0]',
    ],
    ['an entry that is not an object', table([secret]), 'scopes[0]: '],
  ];
  for (const [what, text, message] of cases) {
    it(`rejects ${what} without repeating an identifier`, () => {
      const error = rejection(text);
      expect(error).toContain(message);
      for (const identifier of [secret, TOKEN, OTHER_TOKEN, EMAIL, EMAIL.toLowerCase()]) {
        expect(error).not.toContain(identifier);
      }
    });
  }

  it('names the file when it cannot be read or is invalid', () => {
    const dir = mkdtempSync(join(tmpdir(), 'of-scopes-'));
    try {
      const missing = join(dir, 'missing.json');
      expect(() => loadScopeTable(missing)).toThrow(`Scope file cannot be read: ${missing}`);
      const invalid = join(dir, 'scopes.json');
      writeFileSync(invalid, table([{ ...entries.muse, folders: ['f1'] }]));
      expect(() => loadScopeTable(invalid)).toThrow(
        `Scope file ${invalid} scopes[0] (muse): folders is not allowed with access full`
      );
      writeFileSync(invalid, table(Object.values(entries)));
      expect(loadScopeTable(invalid).entries).toHaveLength(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('summarizes entries with labels in place of identifiers', () => {
    const summary = summarizeScopeTable(parseScopeTable(table(Object.values(entries))));
    expect(summary).toEqual({
      scopes: [
        { name: 'muse', access: 'full', folders: 0, principal: 'service-token:a1b2c3d4' },
        { name: 'writer', access: 'read-write', folders: 1, principal: 'service-token:ffeeddcc' },
        {
          name: 'reader',
          access: 'read',
          folders: 2,
          principal: principalLabel({ kind: 'user', email: 'person@example.com' }),
        },
      ],
    });
    const text = JSON.stringify(summary);
    for (const identifier of [TOKEN, OTHER_TOKEN, EMAIL, EMAIL.toLowerCase(), 'f1', 'f2']) {
      expect(text).not.toContain(identifier);
    }
  });
});

describe('principals', () => {
  it('reads a service token from common_name and a person from email', () => {
    expect(principalOf({ common_name: TOKEN, sub: '' })).toEqual({
      kind: 'service-token',
      clientId: TOKEN,
    });
    expect(principalOf({ email: EMAIL, sub: 'someone' })).toEqual({
      kind: 'user',
      email: 'person@example.com',
    });
  });

  it('names nobody when an assertion carries both identities, neither, or empty values', () => {
    expect(principalOf({ common_name: TOKEN, email: EMAIL })).toBeNull();
    expect(principalOf({ sub: 'someone' })).toBeNull();
    expect(principalOf({ common_name: '', email: '' })).toBeNull();
    expect(principalOf({ common_name: 42 } as never)).toBeNull();
    expect(principalOf({ common_name: '', email: EMAIL })).toEqual({
      kind: 'user',
      email: 'person@example.com',
    });
  });

  it('labels a principal without its identifier', () => {
    expect(principalLabel({ kind: 'service-token', clientId: TOKEN })).toBe(
      'service-token:a1b2c3d4'
    );
    // Eight characters of a short common_name could be all of it.
    for (const clientId of ['cert-cn', 'a.access', 'A1B2C3D4E5F60718293A4B5C6D7E8F90.access']) {
      const label = principalLabel({ kind: 'service-token', clientId });
      expect(label).toMatch(/^service-token:#[0-9a-f]{8}$/);
      expect(label).not.toContain(clientId.slice(0, 4));
    }
    const user = principalLabel({ kind: 'user', email: 'person@example.com' });
    expect(user).toMatch(/^user:[0-9a-f]{8}$/);
    expect(user).not.toContain('person');
    expect(principalLabel(null)).toBe('unidentified');
  });
});

describe('authorizer', () => {
  const scopes = parseScopeTable(table(Object.values(entries)));

  function authorizer(scopeTable: ScopeTable | undefined) {
    const lines: string[] = [];
    return { lines, authorize: createAuthorizer(scopeTable, (line) => lines.push(line)) };
  }

  it('gives every verified caller the whole database when there is no table', () => {
    const { lines, authorize } = authorizer(undefined);
    expect(authorize({ common_name: TOKEN, sub: '' })).toEqual({ allowed: true, scope: undefined });
    expect(authorize({ common_name: TOKEN, sub: '' })).toEqual({ allowed: true, scope: undefined });
    expect(authorize({ sub: 'anyone' })).toEqual({ allowed: true, scope: undefined });
    expect(lines).toEqual([
      'access principal=service-token:a1b2c3d4 scope=off access=full claims=common_name,sub',
      'access principal=unidentified scope=off access=full claims=sub',
    ]);
  });

  it('gives a listed caller its scope and logs it once, by claim names only', () => {
    const { lines, authorize } = authorizer(scopes);
    const claims = { common_name: OTHER_TOKEN, sub: '', iss: 'issuer', type: 'app' };
    expect(authorize(claims)).toEqual({
      allowed: true,
      scope: { name: 'writer', access: 'read-write', folders: ['f1'] },
    });
    authorize(claims);
    expect(authorize({ email: 'PERSON@example.com', sub: 'x' })).toMatchObject({
      allowed: true,
      scope: { name: 'reader' },
    });
    expect(lines).toEqual([
      'access principal=service-token:ffeeddcc scope=writer access=read-write claims=common_name,iss,sub,type',
      `access principal=${principalLabel({ kind: 'user', email: 'person@example.com' })} scope=reader access=read claims=email,sub`,
    ]);
  });

  it('refuses a caller the table does not name, and logs each refusal once', () => {
    const { lines, authorize } = authorizer(scopes);
    const unlisted = { common_name: UNLISTED, sub: '' };
    expect(authorize(unlisted)).toEqual({ allowed: false });
    expect(authorize(unlisted)).toEqual({ allowed: false });
    expect(authorize(unlisted)).toEqual({ allowed: false });
    expect(authorize({ common_name: TOKEN, email: EMAIL })).toEqual({ allowed: false });
    expect(authorize({ sub: 'someone' })).toEqual({ allowed: false });
    // A first refusal is recorded by the first-request line alone.
    expect(lines).toEqual([
      'access principal=service-token:b0b0b0b0 scope=none access=denied claims=common_name,sub',
      'access=denied principal=service-token:b0b0b0b0',
      'access=denied principal=service-token:b0b0b0b0',
      'access principal=unidentified scope=none access=denied claims=common_name,email',
      'access principal=unidentified scope=none access=denied claims=sub',
    ]);
    for (const line of lines) {
      for (const identifier of [TOKEN, EMAIL, UNLISTED, 'someone']) {
        expect(line).not.toContain(identifier);
      }
    }
  });
});
