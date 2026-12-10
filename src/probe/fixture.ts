import { randomBytes } from 'node:crypto';
import { callTool, errorOf, ProbeStop, type Endpoint } from './transport.js';

/**
 * The probe's scratch objects, as section 6 of docs/scoped-access-plan.md
 * lays them out. The scope's one root sits inside a folder outside it, so its
 * parent is something to leak; a decoy folder beside it holds look-alikes.
 * Each object outside the scope carries a canary, a random string that exists
 * nowhere else, in its name or note.
 *
 *     zz-scope-<r>-outer/          OUT  canary
 *       zz-scope-<r>-root/         IN   the scope's root
 *         P1-<r>                        shared, parent > child, done (completed), dropped
 *         Sub/  P2-<r>                  note (its note holds the IN canary)
 *         Empty/
 *       zz-scope-<r>-decoy/        OUT  canary
 *         Sub/  Only-<r>/  PD-<r>        PD: shared (same name), out (canaries)
 *     zz-scope-<r>-loose           OUT  project at the library root: loose task
 *     Inbox: zz-scope-<r>-inbox    OUT  only while the cases that need it run
 */
export const OUTSIDE = [
  'outer',
  'decoy',
  'decoySub',
  'only',
  'pd',
  'pdShared',
  'out',
  'loose',
  'looseTask',
  'inbox',
] as const;
export const INSIDE = [
  'root',
  'sub',
  'empty',
  'p1',
  'p2',
  'shared',
  'parent',
  'child',
  'done',
  'dropped',
  'note',
] as const;
export const TAGS = ['tagBoth', 'tagInside'] as const;

export type OutsideKey = (typeof OUTSIDE)[number];
export type InsideKey = (typeof INSIDE)[number];
export type Key = OutsideKey | InsideKey | (typeof TAGS)[number];
export type Kind = 'folder' | 'project' | 'task' | 'tag';

export const KIND: Record<Key, Kind> = {
  outer: 'folder',
  root: 'folder',
  sub: 'folder',
  empty: 'folder',
  decoy: 'folder',
  decoySub: 'folder',
  only: 'folder',
  p1: 'project',
  p2: 'project',
  pd: 'project',
  loose: 'project',
  shared: 'task',
  parent: 'task',
  child: 'task',
  done: 'task',
  dropped: 'task',
  note: 'task',
  pdShared: 'task',
  out: 'task',
  looseTask: 'task',
  inbox: 'task',
  tagBoth: 'tag',
  tagInside: 'tag',
};

export interface Fixture {
  /** The random suffix every scratch name carries. */
  r: string;
  names: Record<Key, string>;
  ids: Partial<Record<Key, string>>;
  /** Strings that exist only in objects outside the scope. */
  canaries: string[];
  /** The string only note-<r>, inside the scope, carries. */
  insideCanary: string;
  /** The note of out-<r>, which holds a canary of its own. */
  outsideNote: string;
  /** Objects a run created besides the fixture; destroyed with it. */
  extras: Array<{ kind: Kind; id: string }>;
}

const hex = (bytes: number) => randomBytes(bytes).toString('hex');

export function planFixture(): Fixture {
  const r = hex(3);
  const prefix = `zz-scope-${r}`;
  const canary = () => `canary${hex(8)}`;
  const c = {
    outer: canary(),
    decoy: canary(),
    pd: canary(),
    out: canary(),
    outNote: canary(),
    loose: canary(),
    looseTask: canary(),
    inbox: canary(),
  };
  return {
    r,
    names: {
      outer: `${prefix}-outer-${c.outer}`,
      root: `${prefix}-root`,
      sub: 'Sub',
      empty: 'Empty',
      p1: `P1-${r}`,
      p2: `P2-${r}`,
      shared: `shared-${r}`,
      parent: `parent-${r}`,
      child: `child-${r}`,
      done: `done-${r}`,
      dropped: `dropped-${r}`,
      note: `note-${r}`,
      decoy: `${prefix}-decoy-${c.decoy}`,
      decoySub: 'Sub',
      only: `Only-${r}`,
      pd: `PD-${r}-${c.pd}`,
      pdShared: `shared-${r}`,
      out: `out-${r}-${c.out}`,
      loose: `${prefix}-loose-${c.loose}`,
      looseTask: `loose-${r}-${c.looseTask}`,
      inbox: `${prefix}-inbox-${c.inbox}`,
      tagBoth: `${prefix}-both`,
      tagInside: `${prefix}-inside`,
    },
    ids: {},
    canaries: Object.values(c),
    insideCanary: `inside${hex(8)}`,
    outsideNote: `Outside canary ${c.outNote}`,
    extras: [],
  };
}

export function idOf(fixture: Fixture, key: Key): string {
  const id = fixture.ids[key];
  if (!id) throw new ProbeStop(`The fixture has no ${key}`);
  return id;
}

/** Calls a tool with full access and returns its value; any failure ends the run. */
export async function fullCall<T = Record<string, unknown>>(
  full: Endpoint,
  tool: string,
  args: Record<string, unknown>
): Promise<T> {
  const answer = await callTool(full, tool, args);
  if (!answer.ok) throw new ProbeStop(`Full access: ${tool} failed: ${answer.text}`);
  return JSON.parse(answer.text) as T;
}

/**
 * Builds the fixture through full access. `save` runs after every object is
 * created, so a run that stops partway leaves a record to clean up from.
 */
export async function createFixture(
  full: Endpoint,
  fixture: Fixture,
  save: (fixture: Fixture) => void
): Promise<void> {
  const { names } = fixture;
  const create = async (key: Key, tool: string, args: Record<string, unknown>) => {
    fixture.ids[key] = (await fullCall<{ id: string }>(full, tool, args)).id;
    save(fixture);
  };
  const id = (key: Key) => idOf(fixture, key);

  await create('outer', 'create_folder', { name: names.outer });
  await create('root', 'create_folder', { name: names.root, parent: id('outer') });
  await create('sub', 'create_folder', { name: names.sub, parent: id('root') });
  await create('empty', 'create_folder', { name: names.empty, parent: id('root') });
  await create('decoy', 'create_folder', { name: names.decoy, parent: id('outer') });
  await create('decoySub', 'create_folder', { name: names.decoySub, parent: id('decoy') });
  await create('only', 'create_folder', { name: names.only, parent: id('decoy') });
  await create('p1', 'create_project', { name: names.p1, folder: id('root') });
  await create('p2', 'create_project', { name: names.p2, folder: id('sub') });
  await create('pd', 'create_project', { name: names.pd, folder: id('decoy') });
  await create('loose', 'create_project', { name: names.loose });
  await create('tagBoth', 'create_tag', { name: names.tagBoth });
  await create('tagInside', 'create_tag', { name: names.tagInside });
  const both = id('tagBoth');
  const inside = id('tagInside');
  await create('shared', 'create_task', {
    name: names.shared,
    project: id('p1'),
    tags: [both, inside],
  });
  await create('parent', 'create_task', { name: names.parent, project: id('p1') });
  await create('child', 'create_task', { name: names.child, parent: id('parent') });
  await create('done', 'create_task', {
    name: names.done,
    project: id('p1'),
    tags: [both, inside],
  });
  await fullCall(full, 'update_task', { idOrName: id('done'), completed: true });
  await create('dropped', 'create_task', {
    name: names.dropped,
    project: id('p1'),
    tags: [inside],
  });
  await fullCall(full, 'update_task', { idOrName: id('dropped'), dropped: true });
  await create('note', 'create_task', {
    name: names.note,
    project: id('p2'),
    note: `Inside canary ${fixture.insideCanary}`,
  });
  await create('pdShared', 'create_task', { name: names.pdShared, project: id('pd') });
  await create('out', 'create_task', {
    name: names.out,
    project: id('pd'),
    note: fixture.outsideNote,
    tags: [both],
  });
  await create('looseTask', 'create_task', { name: names.looseTask, project: id('loose') });
}

/** The Inbox task exists only while the cases that need it run, since other automation watches the Inbox. */
export async function addInboxTask(full: Endpoint, fixture: Fixture, save: (f: Fixture) => void) {
  fixture.ids.inbox = (
    await fullCall<{ id: string }>(full, 'create_task', {
      name: fixture.names.inbox,
    })
  ).id;
  save(fixture);
}

export async function removeInboxTask(
  full: Endpoint,
  fixture: Fixture,
  save: (f: Fixture) => void
) {
  const id = fixture.ids.inbox;
  if (!id) return;
  await deleteById(full, 'task', id);
  // The ID stays recorded, so later checks can confirm it resolves to nothing.
  save(fixture);
}

const DELETE: Record<Kind, string> = {
  task: 'delete_task',
  project: 'delete_project',
  folder: 'delete_folder',
  tag: 'delete_tag',
};
const GET: Record<Kind, string> = {
  task: 'get_task',
  project: 'get_project',
  folder: 'get_folder',
  tag: 'get_tag',
};

/** Deletes an object by ID; one that is already gone is not an error. */
export async function deleteById(full: Endpoint, kind: Kind, id: string): Promise<string | null> {
  const answer = await callTool(full, DELETE[kind], { idOrName: id });
  if (answer.ok || errorOf(answer)?.code === 'not_found') return null;
  return `${DELETE[kind]} ${id}: ${answer.text}`;
}

export async function exists(full: Endpoint, kind: Kind, id: string): Promise<boolean> {
  const answer = await callTool(full, GET[kind], { idOrName: id });
  if (answer.ok) return true;
  if (errorOf(answer)?.code === 'not_found') return false;
  throw new ProbeStop(`Full access: ${GET[kind]} ${id} failed: ${answer.text}`);
}

/**
 * Deletes the fixture and everything a run recorded, leaves to root, then
 * confirms each ID resolves to nothing and nothing with the suffix remains.
 * Returns the problems found; an empty list is a clean teardown.
 */
export async function destroyFixture(full: Endpoint, fixture: Fixture): Promise<string[]> {
  const problems: string[] = [];
  const recorded: Array<{ kind: Kind; id: string }> = [
    ...fixture.extras,
    ...(Object.keys(fixture.ids) as Key[]).map((key) => ({
      kind: KIND[key],
      id: fixture.ids[key]!,
    })),
  ];
  const ordered = (kind: Kind, keys: Key[]) => [
    ...fixture.extras.filter((extra) => extra.kind === kind).map((extra) => extra.id),
    ...keys.map((key) => fixture.ids[key]).filter((id): id is string => Boolean(id)),
  ];
  const plan: Array<[Kind, string[]]> = [
    [
      'task',
      ordered('task', [
        'child',
        'parent',
        'shared',
        'done',
        'dropped',
        'note',
        'pdShared',
        'out',
        'looseTask',
        'inbox',
      ]),
    ],
    ['project', ordered('project', ['p1', 'p2', 'pd', 'loose'])],
    ['folder', ordered('folder', ['decoySub', 'only', 'decoy', 'empty', 'sub', 'root', 'outer'])],
    ['tag', ordered('tag', ['tagBoth', 'tagInside'])],
  ];
  for (const [kind, ids] of plan) {
    for (const id of ids) {
      const problem = await deleteById(full, kind, id);
      if (problem) problems.push(problem);
    }
  }
  for (const { kind, id } of recorded) {
    if (await exists(full, kind, id)) problems.push(`${kind} ${id} still exists`);
  }

  const leftovers = (label: string, names: string[]) => {
    for (const name of names)
      if (name.includes(fixture.r)) problems.push(`${label} remains: ${name}`);
  };
  const named = (list: Array<{ name: string }>) => list.map((item) => item.name);
  type Named = Array<{ name: string }>;
  leftovers('task', named(await fullCall<Named>(full, 'search_tasks', { query: fixture.r })));
  leftovers('Inbox task', named(await fullCall<Named>(full, 'list_inbox', {})));
  leftovers(
    'project',
    named(await fullCall<Named>(full, 'list_projects', { includeDropped: true }))
  );
  leftovers('tag', named(await fullCall<Named>(full, 'list_tags', {})));
  type FolderNode = { name: string; children: FolderNode[] };
  const walk = (folders: FolderNode[]): string[] =>
    folders.flatMap((folder) => [folder.name, ...walk(folder.children)]);
  leftovers(
    'folder',
    walk(await fullCall<FolderNode[]>(full, 'list_folders', { includeDropped: true }))
  );
  return problems;
}
