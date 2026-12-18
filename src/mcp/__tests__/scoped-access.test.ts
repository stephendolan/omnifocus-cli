import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CapabilityMode } from '../capabilities.js';
import { runMcpHttpServer } from '../http.js';
import { parseScopeTable } from '../scopes.js';
import { SCOPED_READ_TOOLS, SCOPED_WRITE_TOOLS } from './fixtures/scoped-tools.js';

const issuer = 'https://example.cloudflareaccess.com';
const audience = 'test-application-audience';
const keys = await generateKeyPair('RS256');

const FULL = 'full-client.access';
const WRITER = 'writer-client.access';
const READER = 'reader-client.access';
const PERSON = 'person@example.com';
const scopes = parseScopeTable(
  JSON.stringify({
    scopes: [
      { name: 'muse', serviceToken: FULL, access: 'full' },
      { name: 'writer', serviceToken: WRITER, access: 'read-write', folders: ['folder-a'] },
      { name: 'reader', serviceToken: READER, access: 'read', folders: ['folder-a', 'folder-b'] },
      { name: 'person', email: PERSON, access: 'read-write', folders: ['folder-a'] },
    ],
  })
);

function assertion(claims: Record<string, unknown>) {
  return new SignJWT({
    iss: issuer,
    aud: [audience],
    sub: '',
    exp: Math.floor(Date.now() / 1000) + 300,
    ...claims,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .sign(keys.privateKey);
}

type Reply = { status: number; body: Record<string, any>; timing?: string };

function post(port: number, body: object, jwt?: string) {
  return new Promise<Reply>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          Host: 'omnifocus.example.com',
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(jwt ? { 'Cf-Access-Jwt-Assertion': jwt } : {}),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode!,
            body: JSON.parse(data),
            timing: res.headers['server-timing']?.toString(),
          })
        );
      }
    );
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

const listTools = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  },
};

describe('scoped access through Cloudflare Access', () => {
  const fetchMock = spyOn(globalThis, 'fetch');
  const servers: Server[] = [];
  const lines: string[] = [];

  async function listen(mode: CapabilityMode = 'full') {
    const server = await runMcpHttpServer(0, ['omnifocus.example.com'], {
      mode,
      access: { teamDomain: issuer, audience },
      scopes,
      log: (line) => lines.push(line),
    });
    servers.push(server);
    return (server.address() as AddressInfo).port;
  }
  async function toolsFor(port: number, claims: Record<string, unknown>) {
    const response = await post(port, listTools, await assertion(claims));
    expect(response.status).toBe(200);
    return (response.body.result.tools as Array<{ name: string }>).map(({ name }) => name).sort();
  }

  beforeAll(async () => {
    const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'test-key', alg: 'RS256' };
    // Each listener fetches the keys itself, and a response body can be read once.
    fetchMock.mockImplementation(
      Object.assign(async () => Response.json({ keys: [jwk] }), { preconnect() {} })
    );
  });
  afterAll(() => {
    fetchMock.mockRestore();
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  });

  it('gives each service token the tools its entry allows', async () => {
    const port = await listen();
    expect(await toolsFor(port, { common_name: FULL })).toHaveLength(31);
    expect(await toolsFor(port, { common_name: WRITER })).toEqual(
      [...SCOPED_READ_TOOLS, ...SCOPED_WRITE_TOOLS].sort()
    );
    expect(await toolsFor(port, { common_name: READER })).toEqual(SCOPED_READ_TOOLS);
  });

  it('reports listener timings only to an authorized whole-database caller', async () => {
    const port = await listen();
    const full = await post(port, listTools, await assertion({ common_name: FULL }));
    expect(full.timing).toMatch(/^access;dur=[\d.]+, mcp;dur=[\d.]+, total;dur=[\d.]+$/);
    const scoped = await post(port, listTools, await assertion({ common_name: READER }));
    expect(scoped.timing).toBeUndefined();
    expect((await post(port, listTools)).timing).toBeUndefined();
  });

  it('maps a person by email, in any case', async () => {
    const port = await listen();
    expect(await toolsFor(port, { email: 'Person@Example.COM' })).toHaveLength(22);
  });

  it('caps a read-write scope at the read tools on a read-only listener', async () => {
    const port = await listen('read-only');
    expect(await toolsFor(port, { common_name: WRITER })).toEqual(SCOPED_READ_TOOLS);
    const init = await post(port, initialize, await assertion({ common_name: WRITER }));
    expect(init.body.result.instructions).toContain('You can read them but not change anything.');
    expect(init.body.result.instructions).not.toContain('Inbox, marked');
  });

  it('tells a scoped caller its limits when it connects, and tells a full caller nothing', async () => {
    const port = await listen();
    const writer = await post(port, initialize, await assertion({ common_name: WRITER }));
    expect(writer.body.result.instructions).toBe(
      'This connection reaches one OmniFocus folder and everything inside, and nothing else: ' +
        'whatever is outside does not exist here. You can read and change them. Call list_folders ' +
        'to see them. A task created without a project or parent goes to the Inbox, marked with ' +
        'this scope, and cannot be read back. The Inbox cannot be read, perspectives are ' +
        'unavailable, and tags can be read and assigned but not created, changed, or deleted.'
    );
    const reader = await post(port, initialize, await assertion({ common_name: READER }));
    expect(reader.body.result.instructions).toContain('reaches 2 OmniFocus folders');
    expect(reader.body.result.instructions).toContain('You can read them but not change anything.');
    const full = await post(port, initialize, await assertion({ common_name: FULL }));
    expect(full.body.result.instructions).toBeUndefined();
  });

  it('refuses an unlisted caller, and one with both identities or neither, before reading MCP', async () => {
    const port = await listen();
    lines.length = 0;
    const unlisted = { common_name: 'c0ffee00c0ffee00c0ffee00c0ffee00.access' };
    for (const claims of [
      unlisted,
      unlisted,
      { common_name: WRITER, email: PERSON },
      { sub: 'someone' },
    ]) {
      const response = await post(port, listTools, await assertion(claims));
      expect(response.status).toBe(403);
      expect(response.body).toEqual({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'This caller has no access to this server' },
        id: null,
      });
    }
    expect(lines).toEqual([
      'access principal=service-token:c0ffee00 scope=none access=denied claims=aud,common_name,exp,iss,sub',
      'access=denied principal=service-token:c0ffee00',
      'access principal=unidentified scope=none access=denied claims=aud,common_name,email,exp,iss,sub',
      'access principal=unidentified scope=none access=denied claims=aud,exp,iss,sub',
    ]);
  });

  it('refuses a table without Access, and a pinned scope with Access', async () => {
    await expect(runMcpHttpServer(0, [], { scopes })).rejects.toThrow(
      'A scope table requires Cloudflare Access'
    );
    await expect(
      runMcpHttpServer(0, [], {
        access: { teamDomain: issuer, audience },
        scope: scopes.named('writer'),
      })
    ).rejects.toThrow('A pinned scope cannot be combined with Cloudflare Access');
  });
});
