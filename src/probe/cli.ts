/**
 * Runs the scope probe against live listeners. See "Scoped access" in
 * docs/mcp-operations.md for the procedure this belongs to.
 *
 *   bun src/probe/cli.ts fixture-create  --full <url> --record <file>
 *   bun src/probe/cli.ts run             --full <url> --record <file>
 *       [--rw <url> [--rw-credentials <file>] [--rw-scope <name>]]
 *       [--read <url> [--read-credentials <file>] [--read-scope <name>]]
 *       [--sweep exhaustive|reduced] [--report <file>]
 *   bun src/probe/cli.ts fixture-destroy --full <url> --record <file>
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
    sweep: { type: 'string', default: 'exhaustive' },
    report: { type: 'string' },
  },
});

function log(line: string) {
  console.error(`${new Date().toISOString()} ${line}`);
}

function required(name: 'full' | 'record'): string {
  const value = values[name];
  if (!value) throw new ProbeStop(`--${name} is required`);
  return value;
}

async function main() {
  const command = positionals[0];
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
  if (values.rw) {
    const headers = values['rw-credentials'] ? serviceTokenHeaders(values['rw-credentials']) : {};
    callers.push({
      endpoint: httpEndpoint(values['rw-scope']!, values.rw, headers),
      writes: true,
      scope: values['rw-scope']!,
    });
  }
  if (values.read) {
    const headers = values['read-credentials']
      ? serviceTokenHeaders(values['read-credentials'])
      : {};
    callers.push({
      endpoint: httpEndpoint(values['read-scope']!, values.read, headers),
      writes: false,
      scope: values['read-scope']!,
    });
  }
  if (!callers.length) throw new ProbeStop('run needs --rw, --read, or both');
  const sweep = values.sweep === 'reduced' ? 'reduced' : 'exhaustive';
  const fixture = load();
  const { results, calls } = await runProbe({ full, callers, sweep, save, log }, fixture);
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
