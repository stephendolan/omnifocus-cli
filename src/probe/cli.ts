/**
 * Runs the scope probe against live listeners. See "Scoped access" in
 * docs/mcp-operations.md for the procedure this belongs to.
 *
 *   bun src/probe/cli.ts fixture-create  --full <url> --record <file>
 *   bun src/probe/cli.ts run             --full <url> --record <file>
 *       [--rw <url> [--rw-credentials <file>] [--rw-scope <name>]]
 *       [--read <url> [--read-credentials <file>] [--read-scope <name>]]
 *       [--origin <url>] [--sweep exhaustive|reduced] [--report <file>]
 *   bun src/probe/cli.ts fixture-destroy --full <url> --record <file>
 *   bun src/probe/cli.ts refused --endpoint <url> --credentials <file> --by origin|cloudflare
 *
 * `--origin` is the public listener's own address, which the run checks
 * answers 401 to a missing or forged assertion. `refused` sends one request
 * with a token and confirms which layer refuses it: the origin once the
 * token's entry is gone, Cloudflare once the token is deleted.
 *
 * Every call goes to an MCP listener over HTTP; nothing here talks to
 * OmniFocus directly. A credential file holds CF_ACCESS_CLIENT_ID and
 * CF_ACCESS_CLIENT_SECRET, must be mode 600, and is never printed. A run on a
 * fixture that has already had a read-write run fails its layout checks, so
 * run a read-only scope first and a read-write scope last.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createFixture, destroyFixture, planFixture, type Fixture } from './fixture.js';
import { runProbe, type Caller } from './suite.js';
import { httpEndpoint, ProbeStop, serviceTokenHeaders } from './transport.js';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    full: { type: 'string' },
    record: { type: 'string' },
    rw: { type: 'string' },
    'rw-credentials': { type: 'string' },
    'rw-scope': { type: 'string', default: 'probe-rw' },
    read: { type: 'string' },
    'read-credentials': { type: 'string' },
    'read-scope': { type: 'string', default: 'probe-read' },
    origin: { type: 'string' },
    sweep: { type: 'string', default: 'exhaustive' },
    report: { type: 'string' },
    endpoint: { type: 'string' },
    credentials: { type: 'string' },
    by: { type: 'string' },
  },
});

function log(line: string) {
  console.error(`${new Date().toISOString()} ${line}`);
}

function required(name: 'full' | 'record' | 'endpoint' | 'credentials' | 'by'): string {
  const value = values[name];
  if (!value) throw new ProbeStop(`--${name} is required`);
  return value;
}

/** The message the listener refuses a verified caller with when the scope file does not name it. */
const ORIGIN_REFUSAL = 'This caller has no access to this server';

async function refused() {
  const by = required('by');
  if (by !== 'origin' && by !== 'cloudflare') throw new ProbeStop('--by is origin or cloudflare');
  const endpoint = httpEndpoint(
    'refused',
    required('endpoint'),
    serviceTokenHeaders(required('credentials'))
  );
  const { status, body } = await endpoint.post({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const message = (body as { error?: { message?: unknown } } | undefined)?.error?.message;
  const layer =
    status === 403 && message === ORIGIN_REFUSAL ? 'origin' : status === 200 ? null : 'cloudflare';
  log(
    layer === null
      ? 'ADMITTED: the token still reaches the server'
      : layer === 'origin'
        ? 'refused by the origin with 403; its log should show access=denied'
        : `refused before the origin, with HTTP ${status}`
  );
  if (layer !== by) process.exitCode = 1;
}

async function main() {
  const command = positionals[0];
  if (command === 'refused') return refused();
  const full = httpEndpoint('full', required('full'));
  const recordPath = required('record');
  const save = (fixture: Fixture) =>
    writeFileSync(recordPath, `${JSON.stringify(fixture, null, 2)}\n`, { mode: 0o600 });
  const load = () => JSON.parse(readFileSync(recordPath, 'utf8')) as Fixture;

  if (command === 'fixture-create') {
    const fixture = planFixture();
    save(fixture);
    log(
      `creating fixture zz-scope-${fixture.r}; IDs are recorded in ${recordPath} as they are made`
    );
    await createFixture(full, fixture, save);
    log(`created; the scope root is ${fixture.ids.root}`);
    return;
  }
  if (command === 'fixture-destroy') {
    const problems = await destroyFixture(full, load());
    for (const problem of problems) log(`PROBLEM ${problem}`);
    log(problems.length ? `teardown left ${problems.length} problems` : 'teardown is clean');
    if (problems.length) process.exitCode = 1;
    return;
  }
  if (command !== 'run') throw new ProbeStop(`Unknown command: ${command ?? '(none)'}`);

  const callers: Caller[] = [];
  const caller = (url: string, scope: string, writes: boolean, credentials?: string): Caller => {
    const endpoint = (extra: Record<string, string>) =>
      httpEndpoint(scope, url, {
        ...extra,
        ...(credentials ? serviceTokenHeaders(credentials) : {}),
      });
    // Only a caller with a token goes through Cloudflare, where its own headers are a question.
    return {
      endpoint: endpoint({}),
      writes,
      scope,
      ...(credentials ? { withHeaders: endpoint } : {}),
    };
  };
  if (values.rw) {
    callers.push(caller(values.rw, values['rw-scope']!, true, values['rw-credentials']));
  }
  if (values.read) {
    callers.push(caller(values.read, values['read-scope']!, false, values['read-credentials']));
  }
  if (!callers.length) throw new ProbeStop('run needs --rw, --read, or both');
  if (values.sweep !== 'exhaustive' && values.sweep !== 'reduced') {
    throw new ProbeStop('--sweep is exhaustive or reduced');
  }
  const sweep = values.sweep;
  const originUrl = values.origin;
  const origin = originUrl
    ? (headers: Record<string, string>) => httpEndpoint('origin', originUrl, headers)
    : undefined;
  const fixture = load();
  const { results, calls } = await runProbe({ full, callers, origin, sweep, save, log }, fixture);
  const failed = results.filter((result) => !result.ok);
  if (values.report) {
    writeFileSync(values.report, `${JSON.stringify({ calls, results }, null, 2)}\n`);
  }
  for (const result of failed) log(`FAILED ${result.name}\n${result.detail ?? ''}`);
  log(
    `${results.length - failed.length} of ${results.length} cases passed in ${calls} scoped calls`
  );
  if (failed.length) process.exitCode = 1;
}

main().catch((error: unknown) => {
  log(error instanceof ProbeStop ? `STOPPED ${error.message}` : `ERROR ${String(error)}`);
  process.exitCode = 1;
});
