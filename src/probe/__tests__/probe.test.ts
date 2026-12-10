import { describe, expect, it, spyOn } from 'bun:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fakeOmniFocus } from '../../lib/__tests__/fixtures/fake-omnifocus.js';
import type { OmniFocus } from '../../lib/omnifocus.js';
import type { AccessScope } from '../../lib/scope.js';
import { runMcpHttpServer, type McpHttpOptions } from '../../mcp/http.js';
import { parseScopeTable } from '../../mcp/scopes.js';
import { createFixture, destroyFixture, planFixture, type Fixture } from '../fixture.js';
import { outsideMarker, runProbe, unclassifiedArguments, type Caller } from '../suite.js';
import { httpEndpoint, type Endpoint } from '../transport.js';

type Listen = (options: McpHttpOptions) => Promise<string>;

/** Runs `body` with a way to start listeners, and closes every one it started. */
async function listening<T>(body: (listen: Listen) => Promise<T>): Promise<T> {
  const servers: Server[] = [];
  const listen: Listen = async (options) => {
    const server = await runMcpHttpServer(0, [], { log: () => {}, ...options });
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  };
  try {
    return await body(listen);
  } finally {
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  }
}

/**
 * Probes a read-write scope whose listener serves `client`, on a fixture made
 * through `of`, and returns the names of the cases that failed. `prepare` runs
 * once the fixture exists.
 */
async function probeServing(
  of: OmniFocus,
  client: OmniFocus,
  prepare: (fixture: Fixture) => void = () => {}
) {
  return listening(async (listen) => {
    const full = httpEndpoint('full', await listen({ omniFocus: of }));
    const fixture = planFixture();
    await createFixture(full, fixture, () => {});
    prepare(fixture);
    const scope: AccessScope = {
      name: 'probe-rw',
      access: 'read-write',
      folders: [fixture.ids.root!],
    };
    const callers: Caller[] = [
      {
        endpoint: httpEndpoint('probe-rw', await listen({ omniFocus: client, scope })),
        writes: true,
        scope: 'probe-rw',
      },
    ];
    const { results } = await runProbe(
      { full, callers, sweep: 'reduced', save: () => {}, log: () => {} },
      fixture
    );
    return results.filter((result) => !result.ok).map((result) => result.name);
  });
}

describe('scope probe against the fake database', () => {
  it('passes every case, and its teardown leaves nothing behind', async () => {
    const { of } = fakeOmniFocus();
    await listening(async (listen) => {
      const full = httpEndpoint('full', await listen({ omniFocus: of }));
      const fixture = planFixture();
      await createFixture(full, fixture, () => {});
      const folders = [fixture.ids.root!];
      const callers: Caller[] = [
        {
          endpoint: httpEndpoint(
            'probe-rw',
            await listen({
              omniFocus: of,
              scope: { name: 'probe-rw', access: 'read-write', folders },
            })
          ),
          writes: true,
          scope: 'probe-rw',
        },
        {
          endpoint: httpEndpoint(
            'probe-read',
            await listen({ omniFocus: of, scope: { name: 'probe-read', access: 'read', folders } })
          ),
          writes: false,
          scope: 'probe-read',
        },
      ];
      const { results } = await runProbe(
        { full, callers, sweep: 'exhaustive', save: () => {}, log: () => {} },
        fixture
      );
      expect(results.filter((result) => !result.ok)).toEqual([]);
      expect(results.length).toBeGreaterThan(80);
      expect(await destroyFixture(full, fixture)).toEqual([]);
    });
  }, 300_000);

  it('finds a canary joined to a name, and an ID only where it stands alone', () => {
    const canary = outsideMarker('canary0123abcd', 'canary');
    expect(canary.in('{"path":"zz-scope-abc-outer-canary0123abcd/Sub"}')).toBe(true);
    expect(canary.in('{"path":"zz-scope-abc-outer/Sub"}')).toBe(false);
    const id = outsideMarker('id-1', 'id');
    expect(id.in('{"id":"id-12"}')).toBe(false);
    expect(id.in('{"id":"id-1"}')).toBe(true);
    expect(id.in('Task not found: id-1')).toBe(true);
  });

  it('fails O1 when a scoped answer carries the name of a folder outside', async () => {
    const { of } = fakeOmniFocus();
    let outer = '';
    const leaky = Object.create(of) as OmniFocus;
    leaky.forScope = (scope) => {
      const view = of.forScope(scope);
      const getFolder = view.getFolder.bind(view);
      view.getFolder = async (...args: Parameters<OmniFocus['getFolder']>) => ({
        ...(await getFolder(...args)),
        path: `${outer}/${args[0]}`,
      });
      return view;
    };
    const failed = await probeServing(of, leaky, (fixture) => {
      outer = fixture.names.outer;
    });
    expect(failed).toContain('O1: no answer to a scoped caller held a canary or an outside ID');
  }, 300_000);

  it('fails O3 when a scoped write that succeeds also changes a task outside', async () => {
    const { of } = fakeOmniFocus();
    let outside = '';
    const leaky = Object.create(of) as OmniFocus;
    leaky.forScope = (scope) => {
      const view = of.forScope(scope);
      const updateTask = view.updateTask.bind(view);
      view.updateTask = async (...args: Parameters<OmniFocus['updateTask']>) => {
        const result = await updateTask(...args);
        if (args[1].project) await of.updateTask(outside, { flagged: true });
        return result;
      };
      return view;
    };
    const failed = await probeServing(of, leaky, (fixture) => {
      outside = fixture.ids.out!;
    });
    expect(failed).toContain('O3: the scoped writes changed nothing outside the scope');
  }, 300_000);

  it('passes the transport cases behind a stand-in for Cloudflare Access', async () => {
    const issuer = 'https://example.cloudflareaccess.com';
    const audience = 'probe-audience';
    const keys = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'probe-key', alg: 'RS256' };
    const realFetch = globalThis.fetch.bind(globalThis);
    const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(
      Object.assign(
        async (input: string | URL | Request, init?: RequestInit) =>
          String(input instanceof Request ? input.url : input).includes('/cdn-cgi/access/certs')
            ? Response.json({ keys: [jwk] })
            : realFetch(input, init),
        { preconnect() {} }
      )
    );
    const writer = '0123456789abcdef0123456789abcdef.access';
    const reader = 'fedcba9876543210fedcba9876543210.access';
    try {
      const { of } = fakeOmniFocus();
      await listening(async (listen) => {
        const full = httpEndpoint('full', await listen({ omniFocus: of }));
        const fixture = planFixture();
        await createFixture(full, fixture, () => {});
        const folders = [fixture.ids.root!];
        const scopes = parseScopeTable(
          JSON.stringify({
            scopes: [
              { name: 'probe-rw', serviceToken: writer, access: 'read-write', folders },
              { name: 'probe-read', serviceToken: reader, access: 'read', folders },
            ],
          })
        );
        const origin = await listen({
          omniFocus: of,
          access: { teamDomain: issuer, audience },
          scopes,
        });
        // Cloudflare signs an assertion for the token and puts it in place of
        // any the client sent, and passes the client's other headers through.
        const cloudflare =
          (label: string, clientId: string) =>
          (headers: Record<string, string>): Endpoint => ({
            label,
            async post(body) {
              const assertion = await new SignJWT({
                iss: issuer,
                aud: [audience],
                sub: '',
                common_name: clientId,
                exp: Math.floor(Date.now() / 1000) + 300,
              })
                .setProtectedHeader({ alg: 'RS256', kid: 'probe-key' })
                .sign(keys.privateKey);
              return httpEndpoint(label, origin, {
                ...headers,
                'Cf-Access-Jwt-Assertion': assertion,
              }).post(body);
            },
          });
        const callers: Caller[] = [
          {
            endpoint: cloudflare('probe-rw', writer)({}),
            withHeaders: cloudflare('probe-rw', writer),
            writes: true,
            scope: 'probe-rw',
          },
          {
            endpoint: cloudflare('probe-read', reader)({}),
            withHeaders: cloudflare('probe-read', reader),
            writes: false,
            scope: 'probe-read',
          },
        ];
        const { results } = await runProbe(
          {
            full,
            callers,
            origin: (headers) => httpEndpoint('origin', origin, headers),
            sweep: 'reduced',
            save: () => {},
            log: () => {},
          },
          fixture
        );
        expect(results.filter((result) => !result.ok)).toEqual([]);
        expect(results.map((result) => result.name)).toEqual(
          expect.arrayContaining([
            'transport: probe-rw identity headers of its own change nothing',
            'transport: probe-read identity headers of its own change nothing',
            'transport: the origin refuses a missing or forged assertion',
          ])
        );
      });
    } finally {
      fetchMock.mockRestore();
    }
  }, 300_000);

  it('refuses to run while a tool has a string argument it has not classified', () => {
    expect(
      unclassifiedArguments([
        {
          name: 'tool',
          inputSchema: {
            properties: {
              idOrName: { type: 'string' },
              note: { type: 'string' },
              label: { type: 'string' },
              count: { type: 'number' },
              labels: { type: 'array', items: { type: 'string' } },
              maybe: { anyOf: [{ type: 'string' }, { type: 'null' }] },
              mode: { enum: ['a', 'b'] },
            },
          },
        },
      ])
    ).toEqual(['tool.label', 'tool.labels', 'tool.maybe', 'tool.mode']);
  });
});
