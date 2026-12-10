import { describe, expect, it } from 'bun:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fakeOmniFocus } from '../../lib/__tests__/fixtures/fake-omnifocus.js';
import type { AccessScope } from '../../lib/scope.js';
import { runMcpHttpServer } from '../../mcp/http.js';
import { createFixture, destroyFixture, planFixture } from '../fixture.js';
import { runProbe, unclassifiedArguments, type Caller } from '../suite.js';
import { httpEndpoint } from '../transport.js';

describe('scope probe against the fake database', () => {
  it('passes every case, and its teardown leaves nothing behind', async () => {
    const { of } = fakeOmniFocus();
    const servers: Server[] = [];
    const listen = async (scope?: AccessScope) => {
      const server = await runMcpHttpServer(0, [], { omniFocus: of, scope, log: () => {} });
      servers.push(server);
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    };
    try {
      const full = httpEndpoint('full', await listen());
      const fixture = planFixture();
      await createFixture(full, fixture, () => {});
      const folders = [fixture.ids.root!];
      const callers: Caller[] = [
        {
          endpoint: httpEndpoint(
            'probe-rw',
            await listen({ name: 'probe-rw', access: 'read-write', folders })
          ),
          writes: true,
          scope: 'probe-rw',
        },
        {
          endpoint: httpEndpoint(
            'probe-read',
            await listen({ name: 'probe-read', access: 'read', folders })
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
    } finally {
      for (const server of servers) {
        server.closeAllConnections();
        server.close();
      }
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
