import { afterEach, describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { fakeOmniFocus } from '../../lib/__tests__/fixtures/fake-omnifocus.js';
import { createMcpServer } from '../server.js';

describe('MCP lifecycle', () => {
  const clients: Client[] = [];
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
  });

  async function connect() {
    const fake = fakeOmniFocus();
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer({ omniFocus: fake.of });
    const client = new Client({ name: 'test', version: '1' });
    await server.connect(st);
    await client.connect(ct);
    clients.push(client);
    async function call(name: string, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: args });
      const [{ text }] = result.content as { text: string }[];
      if (result.isError) throw new Error(text);
      return JSON.parse(text);
    }
    return { ...fake, client, call };
  }

  for (const kind of ['task', 'project']) {
    it('returns the canonical ' + kind + ' for every transition, by ID and by name', async () => {
      const { call } = await connect();
      const obj = await call('create_' + kind, { name: 'Release' });
      const ref = { idOrName: obj.id };
      const get = () => call('get_' + kind, ref);
      expect(obj).toEqual(await get());
      expect(obj.status).toBe('active');
      for (const key of ['completed', 'dropped', 'singleActionList', 'sequential'])
        expect(obj).not.toHaveProperty(key);
      const edited = await call('update_' + kind, { ...ref, note: 'test' });
      expect(edited).toEqual(await get());
      const transitions = [
        ['complete', 'completed'],
        ['reopen', 'active'],
        ['drop', 'dropped'],
        ['reopen', 'active'],
        ['complete', 'completed'],
        ['drop', 'dropped'],
        ['complete', 'completed'],
      ];
      if (kind === 'project') transitions.push(['hold', 'on hold'], ['reopen', 'active']);
      for (const [verb, status] of transitions) {
        const action = verb + '_' + kind;
        const result = await call(action, ref);
        expect(result).toMatchObject({ id: obj.id, status, note: 'test' });
        expect(result).toEqual(await get());
        expect((await call(action, { idOrName: obj.name })).status).toBe(status);
        const list = await call('list_' + kind + 's', {
          includeCompleted: true,
          includeDropped: true,
        });
        expect(list).toContainEqual(await get());
      }
      expect(await call('delete_' + kind, ref)).toEqual({
        id: obj.id,
        name: obj.name,
        deleted: true,
      });
      await expect(get()).rejects.toThrow('not_found');
    });
  }

  it('keeps hidden work separate from explicitly dropped and completed projects', async () => {
    const { call } = await connect();
    const folder = await call('create_folder', { name: 'Hidden' });
    const p = await call('create_project', { name: 'P', folder: folder.id });
    const t = await call('create_task', { name: 'T', project: p.id });
    await call('drop_task', { idOrName: t.id });
    await call('update_folder', { idOrName: folder.id, status: 'dropped' });
    expect(await call('reopen_task', { idOrName: t.id })).toMatchObject({
      status: 'active',
      effectivelyActive: false,
    });
    const done = await call('create_project', { name: 'Done' });
    const dropped = await call('create_project', { name: 'Dropped' });
    await call('complete_project', { idOrName: done.id });
    await call('drop_project', { idOrName: dropped.id });
    expect(await call('list_projects')).toEqual([]);
    const completed = await call('list_projects', { includeCompleted: true });
    expect(completed).toMatchObject([{ id: done.id, status: 'completed' }]);
    expect(await call('list_projects', { status: 'completed' })).toEqual(completed);
    expect(await call('list_projects', { includeDropped: true })).toMatchObject([
      { id: p.id, status: 'active', effectivelyActive: false },
      { id: dropped.id, status: 'dropped' },
    ]);
    expect(await call('list_projects', { status: 'dropped' })).toMatchObject([{ id: dropped.id }]);
  });

  it('refuses legacy inputs before applying sibling edits', async () => {
    const { call } = await connect();
    for (const [tool, keys] of Object.entries({
      update_task: ['completed', 'dropped'],
      update_project: ['status', 'completed', 'singleActionList', 'sequential'],
      create_project: ['status', 'singleActionList', 'sequential'],
      update_tag: ['parentId'],
    })) {
      const kind = tool.split('_')[1];
      const name = 'Original ' + tool;
      const item = await call('create_' + kind, { name });
      for (const key of keys) {
        const args = tool.startsWith('create') ? {} : { idOrName: item.id };
        const value = key === 'status' ? 'dropped' : key === 'parentId' ? null : true;
        await expect(call(tool, { ...args, name: 'Wrong', [key]: value })).rejects.toThrow(
          '-32602'
        );
      }
      expect((await call('get_' + kind, { idOrName: item.id })).name).toBe(name);
    }
    await expect(call('list_projects', { status: 'done' })).rejects.toThrow('-32602');
    await expect(call('get_perspective_tasks', { name: 'Inbox' })).rejects.toThrow('not found');
    await expect(call('list_perspective_tasks', { name: 'Inbox' })).rejects.toThrow('-32602');
  });

  it('advertises actions in discovery and accepts only a target reference', async () => {
    const { call, client } = await connect();
    const tools = (await client.listTools()).tools;
    const actions = tools.filter((t) => /^(complete|drop|hold|reopen)_/.test(t.name));
    expect(actions).toHaveLength(7);
    for (const { name, inputSchema } of actions) {
      expect(Object.keys(inputSchema.properties ?? {})).toEqual(['idOrName']);
      expect(inputSchema.required).toEqual(['idOrName']);
      await expect(call(name, { idOrName: 'T', note: 'Unexpected' })).rejects.toThrow('-32602');
    }
    for (const [query, verb] of [
      ['finish', 'complete'],
      ['drop', 'drop'],
      ['restore', 'reopen'],
    ]) {
      const result = await call('search_tools', { query });
      for (const kind of ['task', 'project'])
        expect(result.tools).toContainEqual(expect.objectContaining({ name: verb + '_' + kind }));
    }
  });

  it('uses stable perspective IDs and the same task shape for every read', async () => {
    const { call, perspectives, frontWindow, Task } = await connect();
    perspectives.push({
      identifier: 'view1',
      name: 'Custom',
      archivedFilterRules: [],
      archivedTopLevelFilterAggregation: null,
    });
    const task = new Task('Shown');
    frontWindow.visibleTasks = [task];
    expect(await call('list_perspectives')).toContainEqual({ id: 'view1', name: 'Custom' });
    const expected = await call('get_task', { idOrName: 'Shown' });
    expect(await call('list_perspective_tasks', { idOrName: 'view1' })).toEqual([expected]);
    expect(await call('search_tasks', { query: 'Shown' })).toEqual([expected]);
    expect(await call('list_inbox')).toEqual([expected]);
  });

  it('moves folders without cycles, returns canonical results and restores root placement', async () => {
    const { call } = await connect();
    const a = await call('create_folder', { name: 'A' });
    const b = await call('create_folder', { name: 'B' });
    expect(a).toEqual(await call('get_folder', { idOrName: a.id }));
    const ref = { idOrName: b.id };
    const moved = await call('update_folder', {
      ...ref,
      name: 'C',
      parent: a.id,
      status: 'dropped',
    });
    expect(moved).toMatchObject({ name: 'C', parentId: a.id, parent: 'A', status: 'dropped' });
    expect(moved).toEqual(await call('get_folder', ref));
    await expect(
      call('update_folder', { idOrName: a.id, name: 'Wrong', parent: b.id })
    ).rejects.toThrow('invalid');
    expect(await call('get_folder', { idOrName: a.id })).toEqual({ ...a, folderCount: 1 });
    expect(await call('update_folder', { ...ref, parent: null, status: 'active' })).toMatchObject({
      parentId: null,
      status: 'active',
    });
  });

  it('restores folder fields and mixed sibling order when a move goes to the wrong parent', async () => {
    const { call, context, Folder, Project } = await connect();
    const root = new Folder('Root');
    const child = new Folder('Child', root);
    const next = new Project('Next', root);
    const wrong = new Folder('Wrong');
    const move = context.moveSections;
    context.moveSections = (sections) => {
      context.moveSections = move;
      move(sections, wrong.ending);
    };
    const idOrName = child.id.primaryKey;
    await expect(
      call('update_folder', { idOrName, name: 'Changed', status: 'dropped', parent: null })
    ).rejects.toThrow('verification_failed');
    expect(await call('get_folder', { idOrName })).toMatchObject({
      name: 'Child',
      status: 'active',
      parent: 'Root',
    });
    expect(root.sections.map((s) => s.name)).toEqual(['Child', next.name]);
  });
});
