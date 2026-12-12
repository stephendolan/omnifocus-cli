import { describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../../mcp/server.js';
import { OmniFocusError } from '../errors.js';
import { fakeOmniFocus } from './fixtures/fake-omnifocus.js';

const idOf = (object: { id: { primaryKey: string } }) => object.id.primaryKey;
const namesOf = (list: { name: string }[]) => list.map((item) => item.name);

async function failure(promise: Promise<unknown>): Promise<OmniFocusError> {
  const error = await promise.then(
    () => new Error('Expected a rejection'),
    (reason: unknown) => reason
  );
  expect(error).toBeInstanceOf(OmniFocusError);
  return error as OmniFocusError;
}

describe('hierarchy mutations', () => {
  it('creates and converts all project types without replacing the project', async () => {
    const { of } = fakeOmniFocus();
    const p = await of.createProject({ name: 'List', singleActionList: true });
    expect(p).toMatchObject({ type: 'single-action', singleActionList: true, sequential: false });
    for (const type of ['parallel', 'sequential', 'single-action'] as const) {
      expect(await of.updateProject(p.id, { type })).toMatchObject({ id: p.id, type });
      expect(await of.getProject(p.id)).toMatchObject({ id: p.id, type });
    }
    await expect(
      of.updateProject(p.id, { type: 'single-action', sequential: true })
    ).rejects.toThrow('Conflicting');
    expect((await of.getProject(p.id)).type).toBe('single-action');
  });

  it('moves by folder ID/name, clears to root, and exposes done separately', async () => {
    const { of, Folder } = fakeOmniFocus();
    const f = new Folder('Folder');
    const p = await of.createProject({ name: 'Project' });
    for (const folder of [idOf(f), 'Folder', null, '']) {
      expect(await of.updateProject(p.id, { folder })).toMatchObject({
        folder: folder ? 'Folder' : null,
        folderId: folder ? idOf(f) : null,
      });
    }
    expect(await of.updateProject(p.id, { completed: true })).toMatchObject({ status: 'done' });
    expect(await of.listProjects({ status: 'done' })).toMatchObject([{ id: p.id, status: 'done' }]);
    expect(await of.updateProject(p.id, { status: 'dropped' })).toMatchObject({
      status: 'dropped',
    });
  });

  it('creates a project inside a folder and leaves an unchanged folder alone', async () => {
    const { of, Folder, Project } = fakeOmniFocus();
    const f = new Folder('Folder');
    const first = new Project('First', f);
    const created = await of.createProject({ name: 'Second', folder: 'Folder' });
    new Project('Third', f);
    expect(created).toMatchObject({ folder: 'Folder', folderId: idOf(f) });
    await of.updateProject(idOf(first), { folder: 'Folder', note: 'kept in place' });
    expect(namesOf(f.projects)).toEqual(['First', 'Second', 'Third']);
  });

  it('moves immediately before and after an on-hold sibling across an interleaved folder', async () => {
    const { of, Folder, Project } = fakeOmniFocus();
    const parent = new Folder('Parent');
    const moved = new Project('Moved', parent);
    const nested = new Folder('Nested', parent);
    new Project('Nested project', nested);
    const anchor = new Project('Anchor', parent);
    anchor.status = Project.Status.OnHold;

    await of.updateProject(idOf(moved), { before: 'Anchor', note: 'Updated' });
    expect(namesOf(await of.listProjects())).toEqual(['Nested project', 'Moved', 'Anchor']);
    expect(namesOf(parent.sections)).toEqual(['Nested', 'Moved', 'Anchor']);
    expect((await of.getProject(idOf(moved))).note).toBe('Updated');

    await of.updateProject(idOf(moved), { after: idOf(anchor) });
    expect(namesOf(await of.listProjects())).toEqual(['Nested project', 'Anchor', 'Moved']);
    expect(namesOf(parent.sections)).toEqual(['Nested', 'Anchor', 'Moved']);
    expect((await of.getProject(idOf(anchor))).status).toBe('on hold');
  });

  it('reorders root projects on either side of an interleaved root folder', async () => {
    const { of, Folder, Project, context } = fakeOmniFocus();
    const anchor = new Project('Anchor');
    new Folder('Folder');
    const moved = new Project('Moved');
    await of.updateProject(idOf(moved), { after: 'Anchor' });
    expect(namesOf(context.library)).toEqual(['Anchor', 'Moved', 'Folder']);
    await of.updateProject(idOf(moved), { before: idOf(anchor) });
    expect(namesOf(context.library)).toEqual(['Moved', 'Anchor', 'Folder']);
    expect(namesOf(await of.listProjects())).toEqual(['Moved', 'Anchor']);
  });

  it('rejects a cross-parent anchor before applying other fields', async () => {
    const { of, Folder, Project } = fakeOmniFocus();
    const moved = new Project('Moved');
    const anchor = new Project('Anchor', new Folder('Other'));
    const error = await failure(
      of.updateProject(idOf(moved), { before: idOf(anchor), name: 'New' })
    );
    expect(error).toMatchObject({ code: 'invalid', statusCode: 400, changes: 'none' });
    expect(await of.getProject(idOf(moved))).toMatchObject({ name: 'Moved', folder: null });
  });

  it('rejects a folder anchor by exact name or ID', async () => {
    const { of, Folder, Project } = fakeOmniFocus();
    const parent = new Folder('Parent');
    const moved = new Project('Moved', parent);
    const folder = new Folder('Subfolder', parent);
    for (const before of ['Subfolder', idOf(folder)]) {
      const error = await failure(of.updateProject(idOf(moved), { before }));
      expect(error).toMatchObject({ code: 'invalid', statusCode: 400, changes: 'none' });
      expect(error.message).toContain('relative to other projects');
    }
    expect(namesOf(parent.sections)).toEqual(['Moved', 'Subfolder']);
  });

  it('rejects a self anchor and reports a missing project anchor', async () => {
    const { of, Project } = fakeOmniFocus();
    const moved = new Project('Moved');
    expect(await failure(of.updateProject(idOf(moved), { after: 'Moved' }))).toMatchObject({
      code: 'invalid',
      statusCode: 400,
      changes: 'none',
    });
    expect(await failure(of.updateProject(idOf(moved), { before: 'moved' }))).toMatchObject({
      code: 'not_found',
      statusCode: 404,
      changes: 'none',
    });
  });

  it('reports all matching project IDs for an ambiguous anchor and accepts an exact ID', async () => {
    const { of, Project } = fakeOmniFocus();
    const first = new Project('Anchor');
    const second = new Project('Anchor');
    second.status = Project.Status.Done;
    const moved = new Project('Moved');
    const error = await failure(of.updateProject(idOf(moved), { before: 'Anchor' }));
    expect(error).toMatchObject({ code: 'ambiguous', statusCode: 400, changes: 'none' });
    expect(error.message).toContain(idOf(first));
    expect(error.message).toContain(idOf(second));
    await of.updateProject(idOf(moved), { before: idOf(second) });
    expect((await of.listProjects({ includeDropped: true })).map(({ id }) => id)).toEqual([
      idOf(first),
      idOf(moved),
      idOf(second),
    ]);
  });

  it('restores the original next section and other fields when a move leaves a folder in the gap', async () => {
    const { of, Folder, Project, context } = fakeOmniFocus();
    const parent = new Folder('Parent');
    const moved = new Project('Moved', parent);
    new Folder('Original next', parent);
    const gap = new Folder('Gap', parent);
    const anchor = new Project('Anchor', parent);
    const move = context.moveSections;
    let misplace = true;
    context.moveSections = (sections, location) => {
      move(sections, misplace ? gap.before : location);
      misplace = false;
    };
    const error = await failure(
      of.updateProject(idOf(moved), { before: idOf(anchor), note: 'Attempted' })
    );
    expect(error).toMatchObject({ code: 'verification_failed', changes: 'none' });
    expect(namesOf(parent.sections)).toEqual(['Moved', 'Original next', 'Gap', 'Anchor']);
    expect((await of.getProject(idOf(moved))).note).toBeNull();
  });

  it('rejects invalid reorder arguments before changing any fields', async () => {
    const { of, Project } = fakeOmniFocus();
    const moved = new Project('Moved');
    new Project('Anchor');
    for (const [options, issue] of [
      [{ before: '', name: 'New' }, 'before:'],
      [{ after: null, name: 'New' }, 'after:'],
      [{ before: 'Anchor', after: 'Anchor' }, 'Ordering cannot combine'],
      [{ before: 'Anchor', folder: null }, 'Ordering cannot combine'],
      [{ after: 'Anchor', folder: '' }, 'Ordering cannot combine'],
      [{ after: 'Anchor', status: 'active' }, 'Ordering cannot combine'],
      [{ before: 'Anchor', completed: false }, 'Ordering cannot combine'],
    ] as const) {
      await expect(of.updateProject(idOf(moved), options as never)).rejects.toMatchObject({
        statusCode: 400,
        message: expect.stringContaining(issue),
      });
    }
    expect(namesOf(await of.listProjects())).toEqual(['Moved', 'Anchor']);
  });

  it('creates a tag under a parent that has the same name', async () => {
    const { of, Tag } = fakeOmniFocus();
    const parent = new Tag('Home');
    const child = await of.createTag({ name: 'Home', parent: 'Home' });
    expect(child).toMatchObject({ name: 'Home', parentId: idOf(parent) });
    expect(parent.children.map(idOf)).toEqual([child.id]);
  });

  it('reparents tags while preserving identity and rejects cycles', async () => {
    const { of } = fakeOmniFocus();
    const parent = await of.createTag({ name: 'Parent' });
    const child = await of.createTag({ name: 'Child' });
    expect(await of.updateTag(child.id, { parent: parent.id })).toMatchObject({
      id: child.id,
      parentId: parent.id,
    });
    expect((await of.getTag(parent.id)).children).toEqual(['Child']);
    await expect(of.updateTag(parent.id, { parent: child.id })).rejects.toThrow('descendant');
    expect(await of.updateTag(child.id, { parent: null })).toMatchObject({ parent: null });
  });

  it('accepts agreeing parent and parentId and rejects conflicting ones', async () => {
    const { of, Tag } = fakeOmniFocus();
    const a = new Tag('A');
    const b = new Tag('B');
    const child = new Tag('Child');
    expect(await of.updateTag(idOf(child), { parent: 'A', parentId: idOf(a) })).toMatchObject({
      parentId: idOf(a),
    });
    const error = await failure(of.updateTag(idOf(child), { parent: 'A', parentId: idOf(b) }));
    expect(error).toMatchObject({ code: 'invalid', statusCode: 400 });
    expect(child.parent).toBe(a);
  });

  it('orders original tasks and rejects cross-container or conflicting moves', async () => {
    const { of, Project, Task } = fakeOmniFocus();
    const p = new Project('Sequence');
    p.sequential = true;
    const c = new Task('C', p),
      a = new Task('A', p),
      b = new Task('B', p);
    await of.updateTask(idOf(a), { before: idOf(b) });
    await of.updateTask(idOf(c), { after: idOf(b) });
    expect((await of.listTasks({ project: idOf(p) })).map((t) => t.id)).toEqual([
      idOf(a),
      idOf(b),
      idOf(c),
    ]);
    await of.updateTask(idOf(c), { before: idOf(a) });
    expect(namesOf(p.tasks)).toEqual(['C', 'A', 'B']);
    const outsider = new Task('Other', new Project('Other'));
    await expect(of.updateTask(idOf(c), { before: idOf(outsider) })).rejects.toThrow('sibling');
    await expect(of.updateTask(idOf(c), { before: idOf(c) })).rejects.toThrow('itself');
    await expect(of.updateTask(idOf(c), { before: 'missing' })).rejects.toThrow(
      'Task not found: missing'
    );
    await expect(of.updateTask(idOf(c), { before: idOf(a), completed: true })).rejects.toThrow(
      'Ordering'
    );
    expect(namesOf(p.tasks)).toEqual(['C', 'A', 'B']);
  });

  it('orders subtasks under a parent task and top-level inbox tasks', async () => {
    const { of, Project, Task, context } = fakeOmniFocus();
    const group = new Task('Group', new Project('Project'));
    const one = new Task('One', group),
      two = new Task('Two', group);
    await of.updateTask(idOf(two), { before: idOf(one) });
    expect(namesOf(group.tasks)).toEqual(['Two', 'One']);
    expect(await of.getTask(idOf(two))).toMatchObject({ parentTaskId: idOf(group) });

    const first = new Task('First'),
      second = new Task('Second');
    await of.updateTask(idOf(first), { after: idOf(second) });
    expect(namesOf(context.inbox)).toEqual(['Second', 'First']);
    await expect(of.updateTask(idOf(first), { before: idOf(one) })).rejects.toThrow('sibling');
  });

  it('resolves tags before clearing existing assignments or applying a rename', async () => {
    const { of, Project, Tag } = fakeOmniFocus();
    const p = new Project('Original');
    p.addTag(new Tag('Keep'));
    const error = await failure(of.updateProject(idOf(p), { name: 'Changed', tags: ['Missing'] }));
    expect(error).toMatchObject({ code: 'not_found', statusCode: 404 });
    expect(await of.getProject(idOf(p))).toMatchObject({ name: 'Original', tags: ['Keep'] });
  });

  it('replaces tags on tasks and projects by ID, name, or path', async () => {
    const { of, Project, Tag, Task } = fakeOmniFocus();
    const parent = new Tag('Area');
    const nested = new Tag('Work', parent);
    const plain = new Tag('Home');
    const p = new Project('Project');
    const task = new Task('Task', p);
    task.addTag(plain);
    expect(await of.updateTask(idOf(task), { tags: ['Area/Work', idOf(parent)] })).toMatchObject({
      tags: ['Work', 'Area'],
    });
    expect(await of.updateProject(idOf(p), { tags: ['Home'] })).toMatchObject({ tags: ['Home'] });
    expect(await of.updateTask(idOf(task), { tags: [] })).toMatchObject({ tags: [] });
    expect(nested.tasks).toEqual([]);
  });

  it('reports a partial write when the last undo invalidates an earlier restoration', async () => {
    const { of, Project } = fakeOmniFocus();
    const project = new Project('Original');
    project.containsSingletonActions = true;
    Object.defineProperty(project, 'sequential', {
      get: () => false,
      set: () => {
        project.containsSingletonActions = false;
      },
    });
    await expect(of.updateProject(idOf(project), { type: 'sequential' })).rejects.toMatchObject({
      code: 'partial_write',
      changes: 'partial',
      message: expect.stringContaining('singleActionList was not restored'),
    });
  });

  it('restores both underlying type properties after a setter mutates and throws', async () => {
    const { of, Project } = fakeOmniFocus();
    const p = new Project('Original');
    p.containsSingletonActions = true;
    p.sequential = true;
    let singleton = true,
      fail = true;
    Object.defineProperty(p, 'containsSingletonActions', {
      get: () => singleton,
      set: (value) => {
        singleton = value;
        if (fail) {
          fail = false;
          throw new Error('Setter failed');
        }
      },
    });
    await expect(of.updateProject(idOf(p), { type: 'parallel' })).rejects.toThrow('Setter failed');
    expect(p.containsSingletonActions).toBe(true);
    expect(p.sequential).toBe(true);
  });

  it('nests tasks, preserves their children, and supports other edits inside an Inbox group', async () => {
    const { of, Tag } = fakeOmniFocus();
    new Tag('Review');
    const group = await of.createTask({ name: 'Group' });
    const child = await of.createTask({ name: 'Child', parent: group.name });
    const moved = await of.createTask({ name: 'Moved' });
    const grandchild = await of.createTask({ name: 'Grandchild', parent: moved.id });
    await of.updateTask(moved.id, { parent: group.id });
    expect(await of.getTask(group.id)).toMatchObject({
      projectId: null,
      parentTaskId: null,
      childTaskIds: [child.id, moved.id],
    });
    expect(await of.listInboxTasks()).toMatchObject([
      { id: group.id },
      { id: child.id, parentTaskId: group.id, projectId: null },
      { id: moved.id, parentTaskId: group.id, childTaskIds: [grandchild.id] },
      { id: grandchild.id, parentTaskId: moved.id, projectId: null },
    ]);

    await of.updateTask(child.id, { after: moved.id, tags: ['Review'] });
    await of.updateTask(moved.id, { parent: group.id });
    expect((await of.getTask(group.id)).childTaskIds).toEqual([moved.id, child.id]);
    expect(await of.updateTask(child.id, { completed: true })).toMatchObject({
      completed: true,
      parentTaskId: group.id,
      tags: ['Review'],
    });
    expect((await of.listInboxTasks()).map(({ id }) => id)).toEqual([
      group.id,
      moved.id,
      grandchild.id,
    ]);
    expect((await of.getTask(group.id)).childTaskIds).toEqual([moved.id, child.id]);
    expect(await of.updateTask(moved.id, { project: null })).toMatchObject({
      parentTaskId: null,
      childTaskIds: [grandchild.id],
    });
  });

  it('rejects self-parenting, cycles, and invalid parent references before writing', async () => {
    const { of } = fakeOmniFocus();
    const parent = await of.createTask({ name: 'Parent' });
    const child = await of.createTask({ name: 'Child', parent: parent.id });
    const grandchild = await of.createTask({ name: 'Grandchild', parent: child.id });
    const project = await of.createProject({ name: 'Project' });
    await of.createTask({ name: parent.name });
    for (const [reference, code] of [
      [parent.id, 'invalid'],
      [grandchild.id, 'invalid'],
      [project.id, 'invalid'],
      [parent.name, 'ambiguous'],
      ['missing', 'not_found'],
    ]) {
      expect(
        await failure(of.updateTask(parent.id, { parent: reference, note: 'edit' }))
      ).toMatchObject({ code, changes: 'none' });
    }
    expect(await of.getTask(parent.id)).toMatchObject({
      parentTaskId: null,
      childTaskIds: [child.id],
      note: null,
    });
    expect(
      await failure(of.createTask({ name: 'Missing child', parent: 'missing' }))
    ).toMatchObject({ code: 'not_found', changes: 'none' });
    expect(await of.searchTasks('Missing child')).toEqual([]);
    expect(await failure(of.updateTask(project.id, { parent: parent.id }))).toMatchObject({
      code: 'invalid',
      changes: 'none',
    });
  });

  it('restores a task and its sibling order when a later field fails after reparenting', async () => {
    const { of, Tag, Task } = fakeOmniFocus();
    const original = new Task('Original');
    const moved = new Task('Moved', original);
    const next = new Task('Next', original);
    const group = await of.createTask({ name: 'Destination' });
    new Tag('Review');
    Object.defineProperty(moved, 'addTag', { value: () => {} });
    const error = await failure(of.updateTask(idOf(moved), { parent: group.id, tags: ['Review'] }));
    expect(error).toMatchObject({ code: 'verification_failed', changes: 'none' });
    expect((await of.getTask(idOf(original))).childTaskIds).toEqual([idOf(moved), idOf(next)]);
    expect((await of.getTask(group.id)).childTaskIds).toEqual([]);
  });

  it('moves a task between the inbox and a project when every inbox read is a new wrapper', async () => {
    const { of, Project, Task, context } = fakeOmniFocus();
    expect(context.inbox).not.toBe(context.inbox);
    const p = new Project('Destination');
    const task = new Task('Inbox task');
    task.assignedContainer = context.inbox;
    expect(await of.updateTask(idOf(task), { project: idOf(p) })).toMatchObject({
      projectId: idOf(p),
      parentTaskId: null,
    });
    expect((await of.listTasks({ project: idOf(p) })).map((t) => t.id)).toEqual([idOf(task)]);
    for (const project of [null, '']) {
      await of.updateTask(idOf(task), { project: idOf(p) });
      expect(await of.updateTask(idOf(task), { project })).toMatchObject({
        project: null,
        projectId: null,
      });
      expect(namesOf(context.inbox)).toEqual(['Inbox task']);
    }
  });

  it('rejects repeating completion before changing fields or creating occurrences', async () => {
    const { of, Project, Task } = fakeOmniFocus();
    const p = new Project('Recurring');
    const task = new Task('Keep', p);
    Object.assign(task, {
      repetitionRule: {},
      markComplete: () => {
        new Task('Occurrence', p);
      },
    });
    const error = await failure(of.updateTask(idOf(task), { name: 'Wrong', completed: true }));
    expect(error.message).toContain('Repeating task');
    expect(error.code).toBe('invalid');
    expect(namesOf(p.tasks)).toEqual(['Keep']);
  });

  it('reports an ignored reorder and preserves the original order', async () => {
    const { of, Project, Task, context } = fakeOmniFocus();
    const p = new Project('Sequence');
    const a = new Task('A', p),
      b = new Task('B', p);
    context.moveTasks = () => {};
    const error = await failure(of.updateTask(idOf(a), { after: idOf(b) }));
    expect(error).toMatchObject({
      code: 'verification_failed',
      message: 'Write verification failed: order',
    });
    expect(p.tasks.map(idOf)).toEqual([idOf(a), idOf(b)]);
  });

  it('rejects unsupported arguments through MCP without applying valid siblings', async () => {
    const { of } = fakeOmniFocus();
    const p = await of.createProject({ name: 'Original' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer({ omniFocus: of });
    const client = new Client({ name: 'test', version: '1' });
    await server.connect(st);
    await client.connect(ct);
    try {
      const result = await client.callTool({
        name: 'update_project',
        arguments: { idOrName: p.id, name: 'Wrong', bogus: true },
      });
      expect(result.isError).toBe(true);
      expect((await of.getProject(p.id)).name).toBe('Original');
      const created = await client.callTool({
        name: 'create_project',
        arguments: { name: 'List', singleActionList: true },
      });
      expect(created.isError).not.toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe('write verification and restoration', () => {
  it('applies every task field and reads each one back', async () => {
    const { of, Project, Task } = fakeOmniFocus();
    const task = new Task('Before', new Project('Project'));
    const updated = await of.updateTask(idOf(task), {
      name: 'After',
      note: 'line one\nline "two"',
      flagged: true,
      estimatedMinutes: 25,
      due: '2026-12-01T10:00:00.123Z',
      defer: '2026-11-30',
      planned: '2026-11-29T08:00:00Z',
    });
    expect(updated).toMatchObject({
      name: 'After',
      note: 'line one\nline "two"',
      flagged: true,
      estimatedMinutes: 25,
      due: '2026-12-01T10:00:00.123Z',
      planned: '2026-11-29T08:00:00.000Z',
    });
    expect(await of.updateTask(idOf(task), { due: null, defer: '' })).toMatchObject({
      due: null,
      defer: null,
    });
  });

  it('accepts a note that OmniFocus trims or whose line endings it rewrites', async () => {
    const { of, Project, Task } = fakeOmniFocus();
    const project = new Project('Project');
    const task = new Task('Task', project);
    for (const [written, stored] of [
      ['ends with a newline\n', 'ends with a newline'],
      ['  padded  ', 'padded'],
      ['windows\r\nline endings\r\n', 'windows\nline endings'],
      ['old mac\rline endings', 'old mac\nline endings'],
      ['unicode\u2028separators\u2029here', 'unicode\nseparators\nhere'],
      ['\ufeffbyte order mark', 'byte order mark'],
      ['control\u0001character', 'controlcharacter'],
      ['inner  spacing\n\n\tkept', 'inner  spacing\n\n\tkept'],
    ]) {
      expect((await of.updateTask(idOf(task), { note: written })).note).toBe(stored);
      expect((await of.updateProject(idOf(project), { note: written })).note).toBe(stored);
    }
    expect(
      await of.createTask({ name: 'Captured', note: 'first line\r\nsecond line\n' })
    ).toMatchObject({ name: 'Captured', note: 'first line\nsecond line' });
    expect((await of.updateTask(idOf(task), { note: ' \n ' })).note).toBe(null);
  });

  it('still fails a note whose text OmniFocus did not keep, however small the difference', async () => {
    const written = 'first line\nsecond  line';
    // Each rewriting changes something inside the text, which no tolerance covers.
    for (const rewrite of [
      (value: string) => value.slice(0, 5),
      (value: string) => value.replace('second  line', 'second line'),
      (value: string) => value.replace('\n', ' '),
      (value: string) => value.replace('\n', '\n\n'),
      (value: string) => value.replace('first', 'First'),
      (value: string) => value.replace(' ', '\t'),
      (value: string) => `${value}.`,
    ]) {
      const { of, Task } = fakeOmniFocus();
      const task = new Task('Task');
      let stored = 'original';
      Object.defineProperty(task, 'note', {
        get: () => stored,
        set: (value: string) => {
          stored = value === 'original' ? value : rewrite(value);
        },
      });
      const error = await failure(of.updateTask(idOf(task), { note: written }));
      expect(error).toMatchObject({
        code: 'verification_failed',
        changes: 'none',
        message: 'Write verification failed: note',
      });
      expect(stored).toBe('original');
    }
  });

  it('reports a note as restored when undoing it loses only whitespace at its ends', async () => {
    const { of, Task } = fakeOmniFocus();
    const task = new Task('Task');
    // As if typed into OmniFocus: the scripting setter would not have kept these ends.
    task._note = '\tindented\n\n';
    Object.defineProperty(task, 'flagged', { get: () => false, set: () => {} });
    const error = await failure(of.updateTask(idOf(task), { note: 'replacement', flagged: true }));
    expect(error).toMatchObject({ code: 'verification_failed', changes: 'none' });
    expect(task.note).toBe('indented');
  });

  it('undoes earlier writes in a task update when a later write fails', async () => {
    const { of, Project, Task, Tag, context } = fakeOmniFocus();
    const home = new Project('Home');
    const task = new Task('Original', home);
    const other = new Task('Other', home);
    task.addTag(new Tag('Kept'));
    new Tag('New');
    task.flagged = true;
    const destination = new Project('Destination');
    const move = context.moveTasks;
    context.moveTasks = () => {
      context.moveTasks = move;
      throw new Error('Move refused');
    };
    const error = await failure(
      of.updateTask(idOf(task), {
        name: 'Renamed',
        flagged: false,
        due: '2026-12-01',
        project: idOf(destination),
        tags: ['New'],
      })
    );
    expect(error.message).toContain('Move refused');
    expect(error.code).toBe('script_error');
    expect(await of.getTask(idOf(task))).toMatchObject({
      name: 'Original',
      flagged: true,
      due: null,
      projectId: idOf(home),
      tags: ['Kept'],
    });
    expect(home.tasks.map(idOf)).toEqual([idOf(task), idOf(other)]);
  });

  it('puts a task back where it was after a move or reorder that really happened', async () => {
    const { of, Project, Task } = fakeOmniFocus();
    const home = new Project('Home');
    const [first, second, last] = ['First', 'Second', 'Last'].map((name) => new Task(name, home));
    const destination = new Project('Destination');
    new Task('Resident', destination);
    const refuseFlag = (task: InstanceType<typeof Task>) =>
      Object.defineProperty(task, 'flagged', { get: () => false, set: () => {} });

    // The move to another project succeeds, then a later check fails.
    refuseFlag(last);
    await expect(
      of.updateTask(idOf(last), { project: idOf(destination), flagged: true })
    ).rejects.toThrow('Write verification failed: flagged');
    expect(namesOf(home.tasks)).toEqual(['First', 'Second', 'Last']);
    expect(namesOf(destination.tasks)).toEqual(['Resident']);

    refuseFlag(first);
    await expect(of.updateTask(idOf(first), { project: null, flagged: true })).rejects.toThrow(
      'Write verification failed: flagged'
    );
    expect(namesOf(home.tasks)).toEqual(['First', 'Second', 'Last']);

    // The reorder succeeds, then a later check fails.
    refuseFlag(second);
    await expect(
      of.updateTask(idOf(second), { before: idOf(first), flagged: true })
    ).rejects.toThrow('Write verification failed: flagged');
    expect(namesOf(home.tasks)).toEqual(['First', 'Second', 'Last']);
    await expect(of.updateTask(idOf(first), { after: idOf(last), flagged: true })).rejects.toThrow(
      'Write verification failed: flagged'
    );
    expect(namesOf(home.tasks)).toEqual(['First', 'Second', 'Last']);
  });

  it('reports a partial write when a value cannot be put back', async () => {
    const { of, Project, Task, context } = fakeOmniFocus();
    const task = new Task('Original', new Project('Home'));
    let name = 'Original';
    Object.defineProperty(task, 'name', {
      get: () => name,
      set: (value) => {
        if (value === 'Original') throw new Error('Rename refused');
        name = value;
      },
    });
    context.moveTasks = () => {
      throw new Error('Move refused');
    };
    const error = await failure(of.updateTask(idOf(task), { name: 'Renamed', project: null }));
    expect(error.code).toBe('partial_write');
    expect(error.message).toBe(
      'Move refused; restoration failed: project: Move refused; name: Rename refused'
    );
    expect(name).toBe('Renamed');
  });

  it('undoes reversible writes before a lifecycle write and reports a failed lifecycle write as partial', async () => {
    const { of, Project, Task } = fakeOmniFocus();
    const task = new Task('Original', new Project('Home'));
    Object.assign(task, { markComplete: () => {} });
    const error = await failure(of.updateTask(idOf(task), { name: 'Renamed', completed: true }));
    expect(error.code).toBe('partial_write');
    expect(error.message).toBe(
      'Write verification failed: completed; lifecycle write outcome may be partial; read before retrying'
    );
    expect(task.name).toBe('Renamed');

    const untouched = new Task('Untouched', new Project('Other'));
    Object.defineProperty(untouched, 'flagged', {
      get: () => false,
      set: () => {},
    });
    const reverted = await failure(
      of.updateTask(idOf(untouched), { name: 'Renamed', flagged: true, completed: true })
    );
    expect(reverted).toMatchObject({
      code: 'verification_failed',
      message: 'Write verification failed: flagged',
    });
    expect(untouched.name).toBe('Untouched');
    expect(untouched.completed).toBe(false);
  });

  it('preserves completion and drop dates when retrying the same update', async () => {
    const { of, Task } = fakeOmniFocus();
    const original = new Date('2020-01-01T12:00:00Z');
    const done = new Task('Done');
    done.markComplete(original);
    const dropped = new Task('Dropped');
    dropped.drop(false, original);
    await of.updateTask(idOf(done), { completed: true });
    await of.updateTask(idOf(dropped), { dropped: true });
    expect(done.completionDate).toEqual(original);
    expect(dropped.dropDate).toEqual(original);
  });

  it('completes, reopens, drops, and restores a task', async () => {
    const { of, Project, Task } = fakeOmniFocus();
    const task = new Task('Task', new Project('Home'));
    expect(await of.updateTask(idOf(task), { completed: true })).toMatchObject({
      completed: true,
    });
    expect(await of.updateTask(idOf(task), { completed: false })).toMatchObject({
      completed: false,
      completionDate: null,
    });
    expect(await of.updateTask(idOf(task), { dropped: true })).toMatchObject({
      dropped: true,
      effectivelyActive: false,
    });
    expect(await of.updateTask(idOf(task), { dropped: false })).toMatchObject({
      dropped: false,
      effectivelyActive: true,
    });
  });

  it('puts a project and a tag back among their original neighbors after a failed move', async () => {
    const { of, Folder, Project, Tag, context } = fakeOmniFocus();
    const source = new Folder('Source');
    const target = new Folder('Target');
    const [, middle] = ['A', 'B', 'C'].map((name) => new Project(name, source));
    const clearTags = middle.clearTags.bind(middle);
    let refuse = true;
    middle.clearTags = () => {
      if (refuse) {
        refuse = false;
        throw new Error('Tags refused');
      }
      clearTags();
    };
    await expect(
      of.updateProject(idOf(middle), { folder: idOf(target), tags: [] })
    ).rejects.toThrow('Tags refused');
    expect(namesOf(source.projects)).toEqual(['A', 'B', 'C']);
    expect(namesOf(target.projects)).toEqual([]);

    const parent = new Tag('Parent');
    const [, second] = ['One', 'Two', 'Three'].map((name) => new Tag(name));
    Object.defineProperty(second, 'status', {
      get: () => Tag.Status.Active,
      set: () => {},
    });
    await expect(
      of.updateTag(idOf(second), { parent: idOf(parent), status: 'dropped' })
    ).rejects.toThrow('Write verification failed: status');
    expect(namesOf(context.tags)).toEqual(['Parent', 'One', 'Two', 'Three']);
    expect(namesOf(parent.children)).toEqual([]);
  });

  it('deletes a created object whose remaining writes fail, and says so when it cannot', async () => {
    const { of, Tag, Task, context } = fakeOmniFocus();
    new Tag('Real');
    await expect(of.createTask({ name: 'Task', tags: ['Missing'] })).rejects.toThrow(
      'Tag not found: Missing'
    );
    expect(context.flattenedTasks).toEqual([]);

    const addTag = Task.prototype.addTag;
    Task.prototype.addTag = () => {
      throw new Error('Tag refused');
    };
    try {
      await expect(of.createTask({ name: 'Task', tags: ['Real'] })).rejects.toThrow('Tag refused');
      expect(context.flattenedTasks).toEqual([]);

      context.deleteObject = () => {};
      const error = await failure(of.createTask({ name: 'Stuck', tags: ['Real'] }));
      expect(error.code).toBe('partial_write');
      expect(error.message).toBe(
        'Tag refused; created task cleanup failed: Created task still exists'
      );
    } finally {
      Task.prototype.addTag = addTag;
    }
  });
});
