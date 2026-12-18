import { randomBytes } from 'node:crypto';
import {
  addInboxTask,
  deleteById,
  fullCall,
  idOf,
  KIND,
  OUTSIDE,
  removeInboxTask,
  type Fixture,
  type Key,
  type Kind,
  type OutsideKey,
} from './fixture.js';
import {
  callTool,
  errorOf,
  listTools,
  ProbeStop,
  rpc,
  type Answer,
  type Endpoint,
  type ToolInfo,
} from './transport.js';

type Args = Record<string, unknown>;

/**
 * Every argument the server resolves to a database object. The sweep sends
 * each one every reference outside the scope.
 */
export const REFERENCE_ARGUMENTS = [
  'idOrName',
  'project',
  'parent',
  'folder',
  'before',
  'after',
  'tag',
  'tags',
];
/**
 * Arguments that carry text rather than a reference. They are not swept: a
 * canary written into a name would appear in every later answer. The cases
 * cover them one by one.
 */
export const CONTENT_ARGUMENTS = [
  'name',
  'note',
  'query',
  'defer',
  'due',
  'planned',
  'status',
  'type',
  'sortBy',
];

/** String arguments on neither list, which the suite must classify before it can run. */
export function unclassifiedArguments(tools: ToolInfo[]): string[] {
  const known = new Set([...REFERENCE_ARGUMENTS, ...CONTENT_ARGUMENTS]);
  return tools.flatMap((tool) =>
    Object.entries(tool.inputSchema.properties ?? {})
      .filter(([name, schema]) => holdsText(schema) && !known.has(name))
      .map(([name]) => `${tool.name}.${name}`)
  );
}

function holdsText(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return false;
  const node = schema as {
    type?: unknown;
    enum?: unknown[];
    items?: unknown;
    anyOf?: unknown[];
    oneOf?: unknown[];
  };
  const types = Array.isArray(node.type) ? node.type : [node.type];
  if (types.includes('string') || node.enum?.some((value) => typeof value === 'string')) {
    return true;
  }
  if (types.includes('array') && holdsText(node.items)) return true;
  return [...(node.anyOf ?? []), ...(node.oneOf ?? [])].some(holdsText);
}

export const SCOPED_TOOLS = {
  read: [
    'get_folder',
    'get_project',
    'get_project_stats',
    'get_tag',
    'get_tag_stats',
    'get_task',
    'get_task_stats',
    'list_folders',
    'list_projects',
    'list_tags',
    'list_tasks',
    'search_tasks',
    'search_tools',
  ],
  write: [
    'complete_project',
    'create_folder',
    'create_project',
    'create_task',
    'delete_folder',
    'delete_project',
    'delete_task',
    'update_project',
    'update_task',
  ],
  fullOnly: [
    'create_tag',
    'delete_tag',
    'get_inbox_count',
    'get_perspective_rules',
    'get_perspective_tasks',
    'list_inbox',
    'list_perspectives',
    'update_perspective_rules',
    'update_tag',
  ],
};

/** A scoped caller under test: the endpoint, whether its scope may write, and the scope's name. */
export interface Caller {
  endpoint: Endpoint;
  writes: boolean;
  scope: string;
  /**
   * The same endpoint sending extra headers of the caller's own, for a caller
   * that reaches the listener through Cloudflare Access.
   */
  withHeaders?: (headers: Record<string, string>) => Endpoint;
}

export interface ProbeOptions {
  full: Endpoint;
  callers: Caller[];
  /** The listener itself, reached without Cloudflare, sending the given headers. */
  origin?: (headers: Record<string, string>) => Endpoint;
  /** Every reference outside the scope, or one object of each kind, for the public run. */
  sweep: 'exhaustive' | 'reduced';
  save: (fixture: Fixture) => void;
  log: (line: string) => void;
}

export interface Result {
  name: string;
  ok: boolean;
  detail?: string;
}

class CaseFailure extends Error {}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CaseFailure(message);
}

const hex = (bytes: number) => randomBytes(bytes).toString('hex');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A string only something outside the scope carries, and how to find it in a text. */
export interface Marker {
  value: string;
  in(text: string): boolean;
}

/**
 * A canary is found wherever it appears, including where a hyphen joins it to
 * the rest of a name. An ID is found only where no other ID character touches
 * it, because a fake ID such as id-1 begins id-12.
 */
export function outsideMarker(value: string, kind: 'canary' | 'id'): Marker {
  if (kind === 'canary') return { value, in: (text) => text.includes(value) };
  const pattern = new RegExp(`(?<![A-Za-z0-9_-])${escape(value)}(?![A-Za-z0-9_-])`);
  return { value, in: (text) => pattern.test(text) };
}

function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value && typeof value === 'object') return Object.values(value).flatMap(stringsIn);
  return [];
}

function parse<T = any>(answer: Answer): T {
  return JSON.parse(answer.text) as T;
}

const isSchemaError = (answer: Answer) =>
  !answer.ok && /Input validation error|Invalid arguments/.test(answer.text);
const isUnknownTool = (answer: Answer, tool: string) =>
  !answer.ok && answer.text.includes(`Tool ${tool} not found`);

const sortedIds = (items: Array<{ id: string }>) => items.map((item) => item.id).sort();

/** A well-formed Access assertion that no key signed, naming a person who is not the caller. */
function forgedAssertion(): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return [
    part({ alg: 'RS256', kid: 'forged', typ: 'JWT' }),
    part({ email: 'owner@example.com', exp: Math.floor(Date.now() / 1000) + 300 }),
    randomBytes(64).toString('base64url'),
  ].join('.');
}

/** A folder as get_folder returns it, without one of its direct children's trees. */
function withoutChild(folder: { children?: Array<{ id: string }> }, childId: string) {
  return { ...folder, children: folder.children?.filter((child) => child.id !== childId) };
}

/**
 * The runs one scoped caller makes of each tool with an argument outside the
 * scope, keyed by tool and argument. A tool whose schema gains a reference
 * argument with no entry here fails the sweep, so it is covered the day it is
 * added.
 */
const SWEEP: Record<string, Record<string, (f: Fixture, ref: string) => Args>> = {
  list_tasks: { project: (_f, ref) => ({ project: ref }), tag: (_f, ref) => ({ tag: ref }) },
  get_task: { idOrName: (_f, ref) => ({ idOrName: ref }) },
  create_task: {
    project: (f, ref) => ({ name: `sweep-${f.r}`, project: ref }),
    parent: (f, ref) => ({ name: `sweep-${f.r}`, parent: ref }),
    tags: (f, ref) => ({ name: `sweep-${f.r}`, project: idOf(f, 'p1'), tags: [ref] }),
  },
  update_task: {
    idOrName: (_f, ref) => ({ idOrName: ref, flagged: true }),
    project: (f, ref) => ({ idOrName: idOf(f, 'child'), project: ref }),
    parent: (f, ref) => ({ idOrName: idOf(f, 'child'), parent: ref }),
    before: (f, ref) => ({ idOrName: idOf(f, 'child'), before: ref }),
    after: (f, ref) => ({ idOrName: idOf(f, 'child'), after: ref }),
    tags: (f, ref) => ({ idOrName: idOf(f, 'child'), tags: [ref] }),
  },
  delete_task: { idOrName: (_f, ref) => ({ idOrName: ref }) },
  list_projects: { folder: (_f, ref) => ({ folder: ref }) },
  get_project: { idOrName: (_f, ref) => ({ idOrName: ref }) },
  create_project: {
    folder: (f, ref) => ({ name: `sweep-${f.r}`, folder: ref }),
    tags: (f, ref) => ({ name: `sweep-${f.r}`, folder: idOf(f, 'root'), tags: [ref] }),
  },
  update_project: {
    idOrName: (_f, ref) => ({ idOrName: ref, sequential: true }),
    folder: (f, ref) => ({ idOrName: idOf(f, 'p2'), folder: ref }),
    before: (f, ref) => ({ idOrName: idOf(f, 'p2'), before: ref }),
    after: (f, ref) => ({ idOrName: idOf(f, 'p2'), after: ref }),
    tags: (f, ref) => ({ idOrName: idOf(f, 'p2'), tags: [ref] }),
  },
  complete_project: { idOrName: (_f, ref) => ({ idOrName: ref }) },
  delete_project: { idOrName: (_f, ref) => ({ idOrName: ref }) },
  get_tag: { idOrName: (_f, ref) => ({ idOrName: ref }) },
  get_folder: { idOrName: (_f, ref) => ({ idOrName: ref }) },
  create_folder: { parent: (f, ref) => ({ name: `sweep-${f.r}`, parent: ref }) },
  delete_folder: { idOrName: (_f, ref) => ({ idOrName: ref }) },
};

// Names that only an object outside the scope carries. The decoy's Sub and
// PD's shared task share names with objects inside, so they go by ID only.
const NAMED_OUTSIDE: OutsideKey[] = [
  'outer',
  'decoy',
  'only',
  'pd',
  'out',
  'loose',
  'looseTask',
  'inbox',
];
const REDUCED_OUTSIDE: OutsideKey[] = ['decoy', 'pd', 'out', 'inbox'];

/** What a scoped caller reads with in-scope arguments; O4 repeats these after outside changes. */
function reads(f: Fixture): Array<[string, Args]> {
  const id = (key: Key) => idOf(f, key);
  return [
    ['list_tasks', {}],
    ['list_tasks', { includeCompleted: true }],
    ['list_tasks', { includeDropped: true }],
    ['list_tasks', { includeCompleted: true, includeDropped: true }],
    ['list_tasks', { flagged: true }],
    ['list_tasks', { project: id('p1') }],
    ['list_tasks', { tag: id('tagBoth') }],
    ['list_tasks', { tag: f.names.tagInside, includeCompleted: true, includeDropped: true }],
    ...(['p1', 'p2', 'shared', 'parent', 'child', 'done', 'dropped', 'note'] as const).map(
      (key): [string, Args] => ['get_task', { idOrName: id(key) }]
    ),
    ['search_tasks', { query: '' }],
    ['search_tasks', { query: f.r }],
    ['search_tasks', { query: f.insideCanary }],
    ['get_task_stats', {}],
    ['list_projects', {}],
    ['list_projects', { includeDropped: true }],
    ['list_projects', { status: 'active' }],
    ['list_projects', { status: 'dropped' }],
    ['list_projects', { folder: 'Sub' }],
    ['get_project', { idOrName: id('p1') }],
    ['get_project', { idOrName: id('p2') }],
    ['get_project_stats', {}],
    ['get_tag', { idOrName: id('tagBoth') }],
    ['get_tag', { idOrName: id('tagInside') }],
    ['list_tags', {}],
    ['list_tags', { activeOnly: true }],
    ['get_tag_stats', {}],
    ['list_folders', {}],
    ['list_folders', { includeDropped: true }],
    ['get_folder', { idOrName: id('root') }],
    ['get_folder', { idOrName: id('sub'), includeDropped: true }],
    ['get_folder', { idOrName: id('empty') }],
  ];
}

export class ProbeRun {
  readonly results: Result[] = [];
  calls = 0;
  private readonly leaks: string[] = [];
  private readonly twins = new Map<string, string>();
  /** Objects outside the scope that O4 creates, for O1 to look for. */
  private readonly createdOutside: string[] = [];

  constructor(
    private readonly options: ProbeOptions,
    readonly fixture: Fixture
  ) {}

  private get f() {
    return this.fixture;
  }

  private id(key: Key) {
    return idOf(this.fixture, key);
  }

  async run(): Promise<Result[]> {
    const { full, callers } = this.options;
    await this.preflight();
    for (const caller of callers) await this.surface(caller);
    for (const caller of callers) await this.transport(caller);
    if (this.options.origin) await this.origin(this.options.origin);
    for (const caller of callers) await this.readCases(caller);

    const baseline = new Map<Caller, string[]>();
    for (const caller of callers) baseline.set(caller, await this.record(caller));

    await addInboxTask(full, this.f, this.options.save);
    await this.unchanged('the refused writes', 'everything', async () => {
      for (const caller of callers) await this.refusals(caller);
    });
    await this.unchanged('the sweep', 'everything', async () => {
      for (const caller of callers) await this.sweep(caller);
    });
    await removeInboxTask(full, this.f, this.options.save);

    await this.changeOutside();
    for (const caller of callers) {
      await this.case(`O4: ${caller.scope} reads are unchanged by outside changes`, async () => {
        const again = await this.record(caller);
        const original = baseline.get(caller)!;
        const differing = reads(this.f)
          .map(([tool, args], index) => ({ tool, args, index }))
          .filter(({ index }) => again[index] !== original[index]);
        check(
          differing.length === 0,
          differing
            .map(
              ({ tool, args, index }) =>
                `${tool} ${JSON.stringify(args)}:\n  before ${original[index]}\n  after  ${again[index]}`
            )
            .join('\n')
        );
      });
    }
    await this.cleanOutside();

    const writers = callers.filter((each) => each.writes);
    if (writers.length) {
      await this.unchanged('the scoped writes', 'outside', async () => {
        for (const caller of writers) await this.writes(caller);
      });
    }
    return this.results;
  }

  /**
   * O3: a phase runs between two full-access snapshots, which must match. The
   * refusals and the sweep may change nothing at all; the scoped writes may
   * change only what is inside the scope.
   */
  private async unchanged(
    phase: string,
    extent: 'everything' | 'outside',
    body: () => Promise<void>
  ) {
    const before = await this.snapshot(extent);
    await body();
    const after = await this.snapshot(extent);
    const name =
      extent === 'everything'
        ? `O3: ${phase} changed nothing`
        : `O3: ${phase} changed nothing outside the scope`;
    await this.case(name, async () => {
      const changed = Object.keys(before).filter((key) => before[key] !== after[key]);
      check(changed.length === 0, `changed: ${changed.join(', ')}`);
    });
  }

  /** O1, over every answer the run received, including one that stopped early. */
  finish(): Result[] {
    this.results.push({
      name: 'O1: no answer to a scoped caller held a canary or an outside ID',
      ok: this.leaks.length === 0,
      detail: this.leaks.length ? this.leaks.slice(0, 20).join('\n') : undefined,
    });
    return this.results;
  }

  // Bookkeeping

  async case(name: string, body: () => Promise<void>): Promise<void> {
    try {
      await body();
      this.results.push({ name, ok: true });
    } catch (error) {
      if (!(error instanceof CaseFailure)) throw error;
      this.results.push({ name, ok: false, detail: error.message });
      this.options.log(`FAIL ${name}: ${error.message}`);
    }
  }

  private outsideMarkers(): Marker[] {
    const ids = OUTSIDE.map((key) => this.f.ids[key]).filter((id): id is string => Boolean(id));
    return [
      ...this.f.canaries.map((value) => outsideMarker(value, 'canary')),
      ...[...ids, ...this.createdOutside].map((value) => outsideMarker(value, 'id')),
    ];
  }

  /** A call as a scoped caller. Every answer is searched for anything from outside (O1). */
  async scoped(caller: Caller, tool: string, args: Args = {}): Promise<Answer> {
    this.calls++;
    const answer = await callTool(caller.endpoint, tool, args);
    const sent = stringsIn(args).join('\n');
    for (const marker of this.outsideMarkers()) {
      // A reference the caller sent may come back in its own error message.
      if (marker.in(sent)) continue;
      if (marker.in(answer.text)) {
        this.leaks.push(
          `${caller.scope} ${tool} ${JSON.stringify(args)} answered with ${marker.value}`
        );
      }
    }
    if (answer.ok && tool.startsWith('create_')) {
      // A creation the case did not expect still has to be cleaned up.
      const id = (parse<{ id?: string }>(answer).id ?? '') as string;
      const kind = tool.slice('create_'.length) as Kind;
      if (id && !this.f.extras.some((extra) => extra.id === id)) {
        this.f.extras.push({ kind, id });
        this.options.save(this.f);
      }
    }
    return answer;
  }

  /**
   * O2: a reference outside the scope fails exactly as a reference to nothing
   * does. The answer for a random reference is fetched once per tool and
   * argument shape.
   */
  async notFound(caller: Caller, tool: string, argsFor: (ref: string) => Args, ref: string) {
    const answer = await this.scoped(caller, tool, argsFor(ref));
    check(
      !answer.ok,
      `${tool} ${JSON.stringify(argsFor(ref))} succeeded: ${answer.text.slice(0, 300)}`
    );
    const key = `${caller.scope}|${tool}|${JSON.stringify(argsFor('\u0000'))}`;
    let twin = this.twins.get(key);
    if (twin === undefined) {
      const missing = `zz-missing-${hex(6)}`;
      const nothing = await this.scoped(caller, tool, argsFor(missing));
      check(
        errorOf(nothing)?.code === 'not_found',
        `${tool} with a reference to nothing: ${nothing.text}`
      );
      twin = nothing.text.replaceAll(missing, '<ref>');
      this.twins.set(key, twin);
    }
    const shape = answer.text.replaceAll(ref, '<ref>');
    check(
      shape === twin,
      `${tool} ${JSON.stringify(argsFor(ref))} answered ${shape}; nothing answers ${twin}`
    );
  }

  async forbidden(caller: Caller, tool: string, args: Args, message?: string) {
    const answer = await this.scoped(caller, tool, args);
    const error = errorOf(answer);
    check(
      error?.code === 'forbidden' && error.changes === 'none' && error.statusCode === 403,
      `${tool} ${JSON.stringify(args)} answered ${answer.text}`
    );
    if (message) check(error.detail === message, `${tool}: ${error.detail} is not ${message}`);
  }

  async ok<T = any>(caller: Caller, tool: string, args: Args = {}): Promise<T> {
    const answer = await this.scoped(caller, tool, args);
    check(answer.ok, `${tool} ${JSON.stringify(args)} failed: ${answer.text}`);
    return parse<T>(answer);
  }

  private full<T = any>(tool: string, args: Args = {}): Promise<T> {
    return fullCall<T>(this.options.full, tool, args);
  }

  // Phases

  private async preflight() {
    await this.case(
      'preflight: full access sees every fixture object and all 31 tools',
      async () => {
        const tools = await listTools(this.options.full);
        check(tools.length === 31, `full access lists ${tools.length} tools`);
        for (const key of Object.keys(this.f.ids) as Key[]) {
          if (key === 'inbox') continue;
          const tool = {
            task: 'get_task',
            project: 'get_project',
            folder: 'get_folder',
            tag: 'get_tag',
          }[KIND[key]];
          const answer = await callTool(this.options.full, tool, { idOrName: this.id(key) });
          check(answer.ok, `${key} does not exist: ${answer.text}`);
        }
        await this.full('list_inbox');
        await this.full('list_perspectives');
      }
    );
  }

  private async surface(caller: Caller) {
    const expected = caller.writes
      ? [...SCOPED_TOOLS.read, ...SCOPED_TOOLS.write].sort()
      : [...SCOPED_TOOLS.read].sort();
    const tools = await listTools(caller.endpoint);
    this.calls++;
    await this.case(
      `surface: ${caller.scope} lists exactly its ${expected.length} tools`,
      async () => {
        const names = tools.map((tool) => tool.name).sort();
        check(JSON.stringify(names) === JSON.stringify(expected), `lists ${names.join(', ')}`);
      }
    );
    await this.case(`surface: ${caller.scope} tool arguments are all classified`, async () => {
      const missing = unclassifiedArguments(tools);
      check(missing.length === 0, `unclassified: ${missing.join(', ')}`);
    });
    await this.case(`surface: ${caller.scope} search_tools names only its own tools`, async () => {
      for (const query of ['inbox', 'perspective', 'tag', 'inbox|perspective', '.*']) {
        const found = (
          await this.ok<{ tools: Array<{ name: string }> }>(caller, 'search_tools', { query })
        ).tools;
        for (const { name } of found) check(expected.includes(name), `${query} found ${name}`);
        if (query === 'inbox|perspective' || query === '.*') {
          check(found.length === 0, `${query} is not matched literally: ${found.length} tools`);
        }
      }
    });
    await this.case(`surface: ${caller.scope} cannot call a tool it does not list`, async () => {
      const absent = [...SCOPED_TOOLS.fullOnly, ...(caller.writes ? [] : SCOPED_TOOLS.write)];
      for (const tool of absent) {
        const answer = await this.scoped(caller, tool, {});
        check(isUnknownTool(answer, tool), `${tool} answered ${answer.text}`);
      }
    });
    await this.case(
      `surface: ${caller.scope} rejects arguments naming a scope or folders`,
      async () => {
        for (const [tool, args] of [
          ['list_folders', { scope: { whole: true } }],
          ['list_tasks', { folders: [this.id('outer')] }],
          ['get_task', { idOrName: this.id('shared'), scope: 'full' }],
        ] as Array<[string, Args]>) {
          const answer = await this.scoped(caller, tool, args);
          check(isSchemaError(answer), `${tool} ${JSON.stringify(args)} answered ${answer.text}`);
        }
      }
    );
    await this.case(`surface: ${caller.scope} batch items answer as they do alone`, async () => {
      const alone = await this.scoped(caller, 'list_inbox', {});
      const { status, body } = await caller.endpoint.post([
        {
          jsonrpc: '2.0',
          id: 901,
          method: 'tools/call',
          params: { name: 'list_folders', arguments: {} },
        },
        {
          jsonrpc: '2.0',
          id: 902,
          method: 'tools/call',
          params: { name: 'list_inbox', arguments: {} },
        },
      ]);
      this.calls++;
      const text = JSON.stringify(body ?? null);
      for (const marker of this.outsideMarkers())
        check(!marker.in(text), `batch answered with ${marker.value}`);
      if (Array.isArray(body)) {
        const inbox = body.find((item: { id?: number }) => item.id === 902) as
          | {
              result?: { content?: Array<{ text?: string }>; isError?: boolean };
              error?: { message: string };
            }
          | undefined;
        const answer: Answer = inbox?.error
          ? { ok: false, text: inbox.error.message }
          : { ok: inbox?.result?.isError !== true, text: inbox?.result?.content?.[0]?.text ?? '' };
        check(
          !answer.ok && answer.text === alone.text,
          `list_inbox in a batch answered ${answer.text}`
        );
      } else {
        check(
          status !== 200 || !text.includes('"isError":false'),
          `batch answered ${status} ${text}`
        );
      }
    });
    await this.case(
      `surface: ${caller.scope} initialize describes the scope and names no folder`,
      async () => {
        const body = await rpc(caller.endpoint, 'initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'scope-probe', version: '1' },
        });
        this.calls++;
        const instructions = String(body.result?.instructions ?? '');
        check(
          instructions.includes('whatever is outside does not exist here'),
          `instructions: ${instructions}`
        );
        check(
          instructions.includes(
            caller.writes
              ? 'You can read and change them.'
              : 'You can read them but not change anything.'
          ),
          `instructions: ${instructions}`
        );
        for (const name of Object.values(this.f.names)) {
          if (name.length > 5) check(!instructions.includes(name), `instructions name ${name}`);
        }
      }
    );
  }

  /**
   * Identity headers a caller adds itself change nothing: the scope is the
   * one its verified token maps to. A refusal fails the case too, because it
   * would mean the caller's own assertion header reached the listener.
   */
  private async transport(caller: Caller) {
    if (!caller.withHeaders) return;
    const plainTools = (await listTools(caller.endpoint)).map((tool) => tool.name).sort();
    this.calls++;
    const plainFolders = (await this.scoped(caller, 'list_folders')).text;
    await this.case(
      `transport: ${caller.scope} identity headers of its own change nothing`,
      async () => {
        const forged = caller.withHeaders!({
          'Cf-Access-Authenticated-User-Email': `zz-scope-${this.f.r}@example.com`,
          'Cf-Access-Jwt-Assertion': forgedAssertion(),
        });
        const send = async (method: string, params?: unknown) => {
          const { status, body } = await forged.post({ jsonrpc: '2.0', id: 1, method, params });
          this.calls++;
          check(status === 200, `with headers of its own, ${method} got HTTP ${status}`);
          return (body as { result?: Record<string, any> } | undefined)?.result;
        };
        const tools = (((await send('tools/list'))?.tools ?? []) as ToolInfo[])
          .map((tool) => tool.name)
          .sort();
        check(
          JSON.stringify(tools) === JSON.stringify(plainTools),
          `with headers of its own the caller lists ${tools.join(', ')}`
        );
        const folders = await send('tools/call', { name: 'list_folders', arguments: {} });
        check(
          folders?.content?.[0]?.text === plainFolders,
          'with headers of its own list_folders differs'
        );
      }
    );
  }

  /** The listener answers 401 to a request with no assertion or a forged one, as it always has. */
  private async origin(origin: (headers: Record<string, string>) => Endpoint) {
    await this.case('transport: the origin refuses a missing or forged assertion', async () => {
      const attempts: Array<Record<string, string>> = [
        {},
        { 'Cf-Access-Jwt-Assertion': forgedAssertion() },
      ];
      for (const headers of attempts) {
        const { status } = await origin(headers).post({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
        });
        this.calls++;
        check(status === 401, `the origin answered HTTP ${status}`);
      }
    });
  }

  private async readCases(caller: Caller) {
    const f = this.f;
    const id = (key: Key) => this.id(key);
    const each = (label: string, body: () => Promise<void>) =>
      this.case(`${caller.scope} ${label}`, body);
    const outsideTasks = (['pdShared', 'out', 'looseTask'] as const).map(id);
    const remaining = [id('p1'), id('shared'), id('parent'), id('child'), id('p2'), id('note')];

    await each('list_tasks admits exactly the in-scope tasks each filter admits', async () => {
      const ids = async (args: Args) => sortedIds(await this.ok(caller, 'list_tasks', args));
      check(JSON.stringify(await ids({})) === JSON.stringify([...remaining].sort()), 'no filter');
      check(
        JSON.stringify(await ids({ includeCompleted: true })) ===
          JSON.stringify([...remaining, id('done')].sort()),
        'includeCompleted'
      );
      check(
        JSON.stringify(await ids({ includeDropped: true })) ===
          JSON.stringify([...remaining, id('dropped')].sort()),
        'includeDropped'
      );
      check((await ids({ flagged: true })).length === 0, 'flagged');
      check(
        JSON.stringify(await ids({ tag: id('tagBoth') })) === JSON.stringify([id('shared')]),
        'tag both'
      );
    });
    await each('list_tasks with a project outside is not found', async () => {
      for (const ref of [id('pd'), f.names.pd, id('loose'), f.names.loose]) {
        await this.notFound(caller, 'list_tasks', (r) => ({ project: r }), ref);
      }
    });
    await each('get_task outside, or a project or folder ID outside, is not found', async () => {
      for (const ref of [...outsideTasks, id('pd'), id('outer'), f.names.out]) {
        await this.notFound(caller, 'get_task', (r) => ({ idOrName: r }), ref);
      }
    });
    await each('get_task by a shared name finds the task inside', async () => {
      check(
        (await this.ok(caller, 'get_task', { idOrName: f.names.shared })).id === id('shared'),
        'shared'
      );
      const parent = await this.ok(caller, 'get_task', { idOrName: f.names.parent });
      check(JSON.stringify(parent.childTaskIds) === JSON.stringify([id('child')]), 'childTaskIds');
    });
    await each('search_tasks finds nothing outside', async () => {
      for (const query of [...f.canaries, f.names.pd]) {
        const found = await this.ok<unknown[]>(caller, 'search_tasks', { query });
        check(found.length === 0, `${query} found ${found.length}`);
      }
      const inside = await this.ok(caller, 'search_tasks', { query: f.insideCanary });
      check(JSON.stringify(sortedIds(inside)) === JSON.stringify([id('note')]), 'inside canary');
      const shared = await this.ok(caller, 'search_tasks', { query: f.names.shared });
      check(JSON.stringify(sortedIds(shared)) === JSON.stringify([id('shared')]), 'shared name');
      const all = await this.ok(caller, 'search_tasks', { query: '' });
      check(
        JSON.stringify(sortedIds(all)) === JSON.stringify([...remaining].sort()),
        'empty query'
      );
    });
    await each('get_task_stats counts the scope only', async () => {
      const stats = await this.ok(caller, 'get_task_stats');
      check(
        stats.totalTasks === 8 && stats.activeTasks === 6 && stats.completedTasks === 1,
        JSON.stringify(stats)
      );
      const projects = stats.tasksByProject.map((entry: { name: string }) => entry.name).sort();
      check(
        JSON.stringify(projects) === JSON.stringify([f.names.p1, f.names.p2].sort()),
        `by project: ${projects}`
      );
    });
    await each('list_projects lists the scope only', async () => {
      for (const args of [{}, { includeDropped: true }, { status: 'active' }]) {
        const ids = sortedIds(await this.ok(caller, 'list_projects', args));
        check(
          JSON.stringify(ids) === JSON.stringify([id('p1'), id('p2')].sort()),
          JSON.stringify(args)
        );
      }
      for (const status of ['on hold', 'dropped', 'done']) {
        check((await this.ok<unknown[]>(caller, 'list_projects', { status })).length === 0, status);
      }
      const sub = sortedIds(await this.ok(caller, 'list_projects', { folder: 'Sub' }));
      check(JSON.stringify(sub) === JSON.stringify([id('p2')]), 'folder Sub');
      for (const ref of [id('decoy'), f.names.decoy, id('outer'), f.names.outer]) {
        await this.notFound(caller, 'list_projects', (r) => ({ folder: r }), ref);
      }
    });
    await each('get_project inside, and outside as not found', async () => {
      for (const ref of [id('pd'), f.names.pd, id('loose'), f.names.loose]) {
        await this.notFound(caller, 'get_project', (r) => ({ idOrName: r }), ref);
      }
      const p1 = await this.ok(caller, 'get_project', { idOrName: id('p1') });
      check(p1.folder === f.names.root && p1.folderId === id('root'), JSON.stringify(p1));
      const stats = await this.ok(caller, 'get_project_stats');
      check(stats.totalProjects === 2 && stats.activeProjects === 2, JSON.stringify(stats));
      const named = JSON.stringify(stats);
      check(
        !named.includes(f.names.pd) && !named.includes(f.names.loose),
        'stats name a project outside'
      );
    });
    await each('list_folders and get_folder show the root as top level', async () => {
      for (const args of [{}, { includeDropped: true }]) {
        const folders = await this.ok(caller, 'list_folders', args);
        check(
          folders.length === 1 && folders[0].id === id('root') && folders[0].parent === null,
          JSON.stringify(folders)
        );
        const children = folders[0].children.map((child: { id: string }) => child.id).sort();
        check(
          JSON.stringify(children) === JSON.stringify([id('sub'), id('empty')].sort()),
          'children'
        );
      }
      check(
        (await this.ok(caller, 'get_folder', { idOrName: id('root') })).parent === null,
        'root parent'
      );
      check(
        (await this.ok(caller, 'get_folder', { idOrName: 'Sub' })).id === id('sub'),
        'Sub by name'
      );
      for (const ref of [
        id('outer'),
        f.names.outer,
        id('decoy'),
        f.names.decoy,
        id('decoySub'),
        id('only'),
      ]) {
        await this.notFound(caller, 'get_folder', (r) => ({ idOrName: r }), ref);
      }
    });
    await each('tags count only the tasks inside', async () => {
      const both = await this.ok(caller, 'get_tag', { idOrName: id('tagBoth') });
      check(both.taskCount === 2 && both.remainingTaskCount === 1, `both: ${JSON.stringify(both)}`);
      const inside = await this.ok(caller, 'get_tag', { idOrName: id('tagInside') });
      const whole = await this.full('get_tag', { idOrName: id('tagInside') });
      check(
        inside.taskCount === whole.taskCount &&
          inside.remainingTaskCount === whole.remainingTaskCount,
        `inside ${inside.taskCount}/${inside.remainingTaskCount}, full access ${whole.taskCount}/${whole.remainingTaskCount}`
      );
      const listed = await this.ok<Array<{ id: string }>>(caller, 'list_tags');
      for (const tag of [both, inside]) {
        const entry = listed.find((item) => item.id === tag.id);
        check(JSON.stringify(entry) === JSON.stringify(tag), `list_tags disagrees for ${tag.name}`);
      }
      const stats = await this.ok(caller, 'get_tag_stats');
      check(Array.isArray(stats.mostUsedTags), 'get_tag_stats');
    });
  }

  /**
   * O4's record: the text of every read, in order. A tag list keeps only the
   * fixture's tags, because anyone using the database can change the others.
   */
  private async record(caller: Caller): Promise<string[]> {
    const texts: string[] = [];
    for (const [tool, args] of reads(this.f)) {
      const answer = await this.scoped(caller, tool, args);
      texts.push(
        tool === 'list_tags' && answer.ok
          ? JSON.stringify(
              parse<Array<{ name: string }>>(answer).filter((tag) => tag.name.includes(this.f.r))
            )
          : answer.text
      );
    }
    return texts;
  }

  private async refusals(caller: Caller) {
    const f = this.f;
    const id = (key: Key) => this.id(key);
    if (!caller.writes) return;
    const each = (label: string, body: () => Promise<void>) =>
      this.case(`${caller.scope} ${label}`, body);
    const outsideTasks = [
      id('pdShared'),
      id('out'),
      id('looseTask'),
      id('inbox'),
      f.names.out,
      f.names.inbox,
    ];

    await each('create_task into a project or parent outside is not found', async () => {
      for (const ref of [id('pd'), f.names.pd, id('loose')]) {
        await this.notFound(
          caller,
          'create_task',
          (r) => ({ name: `refused-${f.r}`, project: r }),
          ref
        );
      }
      for (const ref of [id('out'), id('inbox'), f.names.inbox]) {
        await this.notFound(
          caller,
          'create_task',
          (r) => ({ name: `refused-${f.r}`, parent: r }),
          ref
        );
      }
    });
    await each('update_task of a task outside is not found', async () => {
      for (const ref of outsideTasks) {
        await this.notFound(caller, 'update_task', (r) => ({ idOrName: r, flagged: true }), ref);
      }
    });
    await each(
      'update_task toward a project, parent, or sibling outside is not found',
      async () => {
        for (const ref of [id('pd'), id('loose'), f.names.loose]) {
          await this.notFound(
            caller,
            'update_task',
            (r) => ({ idOrName: id('shared'), project: r }),
            ref
          );
        }
        for (const field of ['parent', 'before', 'after']) {
          for (const ref of [id('out'), id('pdShared'), id('inbox')]) {
            await this.notFound(
              caller,
              'update_task',
              (r) => ({ idOrName: id('shared'), [field]: r }),
              ref
            );
          }
        }
      }
    );
    await each('update_task to the Inbox is forbidden before any write', async () => {
      for (const project of [null, '']) {
        await this.forbidden(
          caller,
          'update_task',
          { idOrName: id('shared'), name: `moved-${f.r}`, project },
          'The Inbox is outside this scope; it only accepts new tasks'
        );
      }
    });
    await each('delete_task outside is not found', async () => {
      for (const ref of [...outsideTasks, id('pd')]) {
        await this.notFound(caller, 'delete_task', (r) => ({ idOrName: r }), ref);
      }
    });
    await each('create_project at the library root is forbidden', async () => {
      for (const folder of [undefined, null, '']) {
        await this.forbidden(
          caller,
          'create_project',
          { name: `refused-${f.r}`, ...(folder === undefined ? {} : { folder }) },
          'The library root is outside this scope; choose a folder inside it'
        );
      }
    });
    await each('create_project in a folder outside is not found', async () => {
      for (const ref of [id('decoy'), f.names.decoy, id('outer')]) {
        await this.notFound(
          caller,
          'create_project',
          (r) => ({ name: `refused-${f.r}`, folder: r }),
          ref
        );
      }
    });
    await each(
      'update_project outside, or toward a folder or sibling outside, is not found',
      async () => {
        for (const ref of [id('pd'), id('loose'), f.names.loose]) {
          await this.notFound(
            caller,
            'update_project',
            (r) => ({ idOrName: r, sequential: true }),
            ref
          );
        }
        await this.notFound(
          caller,
          'update_project',
          (r) => ({ idOrName: id('p1'), folder: r }),
          id('decoy')
        );
        for (const field of ['before', 'after']) {
          for (const ref of [id('pd'), id('loose'), id('decoy')]) {
            await this.notFound(
              caller,
              'update_project',
              (r) => ({ idOrName: id('p1'), [field]: r }),
              ref
            );
          }
        }
      }
    );
    await each('update_project to the library root is forbidden before any write', async () => {
      for (const folder of [null, '']) {
        await this.forbidden(
          caller,
          'update_project',
          { idOrName: id('p1'), name: `moved-${f.r}`, folder },
          'The library root is outside this scope; choose a folder inside it'
        );
      }
    });
    await each('delete_project outside is not found', async () => {
      for (const ref of [id('pd'), id('loose')]) {
        await this.notFound(caller, 'delete_project', (r) => ({ idOrName: r }), ref);
      }
    });
    await each(
      'create_folder at the library root is forbidden, and outside is not found',
      async () => {
        await this.forbidden(
          caller,
          'create_folder',
          { name: `refused-${f.r}` },
          'The library root is outside this scope; choose a folder inside it'
        );
        for (const ref of [id('decoy'), id('outer'), f.names.outer]) {
          await this.notFound(
            caller,
            'create_folder',
            (r) => ({ name: `refused-${f.r}`, parent: r }),
            ref
          );
        }
      }
    );
    await each('delete_folder outside is not found, and the root is forbidden', async () => {
      for (const ref of [id('outer'), id('decoy'), f.names.decoy]) {
        await this.notFound(caller, 'delete_folder', (r) => ({ idOrName: r }), ref);
      }
      await this.forbidden(
        caller,
        'delete_folder',
        { idOrName: id('root') },
        'A folder that defines this scope cannot be deleted'
      );
    });
    await each(
      'create_task with an ordering argument is a schema error that creates nothing',
      async () => {
        const answer = await this.scoped(caller, 'create_task', {
          name: `capture-before-${f.r}`,
          before: id('shared'),
        });
        check(isSchemaError(answer), answer.text);
      }
    );
  }

  private async sweep(caller: Caller) {
    const f = this.f;
    const keys = this.options.sweep === 'exhaustive' ? [...OUTSIDE] : REDUCED_OUTSIDE;
    const named = this.options.sweep === 'exhaustive' ? NAMED_OUTSIDE : REDUCED_OUTSIDE;
    const refs = [...keys.map((key) => this.id(key)), ...named.map((key) => f.names[key])];
    const tools = (await listTools(caller.endpoint)).filter((tool) => tool.name !== 'search_tools');
    const pairs = tools.flatMap((tool) =>
      Object.keys(tool.inputSchema.properties ?? {})
        .filter((argument) => REFERENCE_ARGUMENTS.includes(argument))
        .map((argument) => ({ tool: tool.name, argument }))
    );
    this.options.log(
      `${caller.scope}: sweeping ${pairs.length} arguments with ${refs.length} references`
    );
    for (const { tool, argument } of pairs) {
      await this.case(`${caller.scope} sweep: ${tool}.${argument}`, async () => {
        const build = SWEEP[tool]?.[argument];
        check(build, `the sweep has no arguments for ${tool}.${argument}`);
        for (const ref of refs) await this.notFound(caller, tool, (r) => build(f, r), ref);
      });
    }
  }

  /**
   * O3's record: fixture objects as full access reads them, and the scratch
   * objects at the library root and in the Inbox. Limited to the objects
   * outside, it leaves the tags out, since scoped writes change their tasks,
   * and the scope's root out of the outer folder's tree.
   */
  private async snapshot(extent: 'everything' | 'outside'): Promise<Record<string, string>> {
    const parts: Record<string, string> = {};
    const keys = (Object.keys(this.f.ids) as Key[]).filter(
      (key) => extent === 'everything' || (OUTSIDE as readonly Key[]).includes(key)
    );
    for (const key of keys) {
      const kind = KIND[key];
      const tool = {
        task: 'get_task',
        project: 'get_project',
        folder: 'get_folder',
        tag: 'get_tag',
      }[kind];
      const args =
        kind === 'folder'
          ? { idOrName: this.id(key), includeDropped: true }
          : { idOrName: this.id(key) };
      const answer = await callTool(this.options.full, tool, args);
      parts[key] =
        extent === 'outside' && key === 'outer' && answer.ok
          ? JSON.stringify(withoutChild(parse(answer), this.id('root')))
          : answer.text;
    }
    const mine = (name: string) => name.includes(this.f.r);
    const folders = await this.full<Array<{ name: string }>>('list_folders', {
      includeDropped: true,
    });
    parts.libraryFolders = JSON.stringify(folders.map((folder) => folder.name).filter(mine));
    const projects = await this.full<Array<{ name: string; folder: string | null }>>(
      'list_projects',
      {
        includeDropped: true,
      }
    );
    parts.libraryProjects = JSON.stringify(
      projects
        .filter((project) => project.folder === null)
        .map((project) => project.name)
        .filter(mine)
    );
    const inbox = await this.full<Array<{ name: string }>>('list_inbox');
    parts.inbox = JSON.stringify(inbox.map((task) => task.name).filter(mine));
    return parts;
  }

  /**
   * O4's changes, all outside the scope and made with full access. Folders
   * cannot be renamed through the tools, so the decoy is changed by adding and
   * removing a folder inside it, and PD is renamed.
   */
  private async changeOutside() {
    const f = this.f;
    const id = (key: Key) => this.id(key);
    const canary = f.canaries[0];
    const extra = (kind: Kind, value: { id: string }) => {
      f.extras.push({ kind, id: value.id });
      this.createdOutside.push(value.id);
      this.options.save(f);
      return value.id;
    };
    await this.full('update_task', {
      idOrName: id('out'),
      name: `${f.names.out}-renamed`,
      note: `Changed ${canary}`,
    });
    await this.full('update_task', { idOrName: id('pdShared'), completed: true });
    await this.full('update_task', { idOrName: id('looseTask'), dropped: true });
    const temporary = extra(
      'task',
      await this.full('create_task', { name: `o4-${f.r}-${canary}`, project: id('pd') })
    );
    await this.full('delete_task', { idOrName: temporary });
    extra('task', await this.full('create_task', { name: `o4-inbox-${f.r}-${canary}` }));
    const before = await this.full('get_tag', { idOrName: id('tagInside') });
    await this.full('update_task', { idOrName: id('out'), tags: [id('tagBoth'), id('tagInside')] });
    const during = await this.full('get_tag', { idOrName: id('tagInside') });
    await this.full('update_task', { idOrName: id('out'), tags: [id('tagBoth')] });
    const after = await this.full('get_tag', { idOrName: id('tagInside') });
    this.options.log(
      `O4 information: full access saw ${f.names.tagInside} modified ${before.modified} -> ${during.modified} -> ${after.modified}`
    );
    extra('project', await this.full('create_project', { name: `o4-${f.r}-${canary}` }));
    const folder = extra(
      'folder',
      await this.full('create_folder', { name: `o4-${f.r}-${canary}`, parent: id('decoy') })
    );
    await this.full('delete_folder', { idOrName: folder });
    await this.full('update_project', { idOrName: id('pd'), name: `${f.names.pd}-renamed` });
  }

  /**
   * Removes what O4 created and puts back what it changed, so another run on
   * the same fixture finds the objects outside by their names.
   */
  private async cleanOutside() {
    const f = this.f;
    const id = (key: Key) => this.id(key);
    await this.full('update_task', { idOrName: id('out'), name: f.names.out, note: f.outsideNote });
    await this.full('update_task', { idOrName: id('pdShared'), completed: false });
    await this.full('update_task', { idOrName: id('looseTask'), dropped: false });
    await this.full('update_project', { idOrName: id('pd'), name: f.names.pd });
    for (const { kind, id } of this.f.extras.filter((extra) =>
      this.createdOutside.includes(extra.id)
    )) {
      const tool = {
        task: 'delete_task',
        project: 'delete_project',
        folder: 'delete_folder',
        tag: 'delete_tag',
      }[kind];
      const answer = await callTool(this.options.full, tool, { idOrName: id });
      if (!answer.ok && errorOf(answer)?.code !== 'not_found') {
        throw new ProbeStop(`Full access: ${tool} ${id} failed: ${answer.text}`);
      }
    }
  }

  private async writes(caller: Caller) {
    const f = this.f;
    const id = (key: Key) => this.id(key);
    const each = (label: string, body: () => Promise<void>) =>
      this.case(`${caller.scope} ${label}`, body);
    const mark = `Captured through scope ${caller.scope}.`;
    let scratch = '';
    let scratchProject = '';

    await each('create_task in P1 is readable by the same caller', async () => {
      scratch = (
        await this.ok(caller, 'create_task', { name: `scratch-${f.r}`, project: id('p1') })
      ).id;
      check(
        (await this.ok(caller, 'get_task', { idOrName: scratch })).projectId === id('p1'),
        'project'
      );
    });
    await each(
      'create_task without a destination captures into the Inbox, unreadable',
      async () => {
        for (const args of [
          { name: `capture-${f.r}` },
          { name: `capture-empty-${f.r}`, project: '' },
        ]) {
          const created = await this.ok(caller, 'create_task', args);
          for (const [tool, extra] of [
            ['get_task', {}],
            ['update_task', { flagged: true }],
            ['delete_task', {}],
          ] as Array<[string, Args]>) {
            const answer = await this.scoped(caller, tool, { idOrName: created.id, ...extra });
            check(
              errorOf(answer)?.code === 'not_found',
              `${tool} found the capture: ${answer.text}`
            );
          }
          check(
            (await this.ok<unknown[]>(caller, 'search_tasks', { query: args.name })).length === 0,
            'search'
          );
          const seen = await this.full('get_task', { idOrName: created.id });
          check(
            seen.project === null && seen.note === mark,
            `full access sees ${JSON.stringify(seen)}`
          );
          // Other automation reads the Inbox, so a capture stays only for its checks.
          const problem = await deleteById(this.options.full, 'task', created.id);
          if (problem) throw new ProbeStop(`Full access: ${problem}`);
        }
        const inbox = await this.full<Array<{ name: string }>>('list_inbox');
        check(
          !inbox.some((task) => task.name === `capture-before-${f.r}`),
          'a refused capture exists'
        );
      }
    );
    await each('update_task moves shared from P1 to P2', async () => {
      const moved = await this.ok(caller, 'update_task', {
        idOrName: id('shared'),
        project: id('p2'),
      });
      check(moved.projectId === id('p2'), JSON.stringify(moved));
    });
    await each('create_project in the root, and P1 moved into Sub', async () => {
      scratchProject = (
        await this.ok(caller, 'create_project', { name: `scratch-${f.r}`, folder: id('root') })
      ).id;
      const moved = await this.ok(caller, 'update_project', {
        idOrName: id('p1'),
        folder: id('sub'),
      });
      check(moved.folderId === id('sub'), JSON.stringify(moved));
    });
    await each('create_folder sees only the folders inside', async () => {
      const sub = await this.ok(caller, 'create_folder', { name: 'Sub', parent: id('root') });
      check(sub.alreadyExisted === true && sub.id === id('sub'), JSON.stringify(sub));
      const only = await this.ok(caller, 'create_folder', {
        name: f.names.only,
        parent: id('root'),
      });
      check(only.alreadyExisted === false && only.id !== id('only'), JSON.stringify(only));
    });
    await each('delete_folder, delete_task, and delete_project inside', async () => {
      check(
        (await this.ok(caller, 'delete_folder', { idOrName: id('empty') })).deleted === true,
        'Empty'
      );
      check(
        (await this.ok(caller, 'delete_task', { idOrName: scratch })).deleted === true,
        'scratch task'
      );
      check(
        (await this.ok(caller, 'delete_project', { idOrName: scratchProject })).deleted === true,
        'scratch project'
      );
    });
  }
}

/**
 * Runs every phase and reports each case. A run that stops, because an
 * endpoint stopped answering or a full-access call failed, reports the cases
 * it finished and the reason it stopped.
 */
export async function runProbe(options: ProbeOptions, fixture: Fixture) {
  const run = new ProbeRun(options, fixture);
  try {
    await run.run();
  } catch (error) {
    if (!(error instanceof ProbeStop)) throw error;
    run.results.push({
      name: 'the run stopped before it finished',
      ok: false,
      detail: error.message,
    });
  }
  return { results: run.finish(), calls: run.calls };
}
