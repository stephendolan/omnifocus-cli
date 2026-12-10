import { describe, expect, it } from 'bun:test';
import { OmniFocusCliError, type OmniFocusError } from '../errors.js';
import type { OmniFocus } from '../omnifocus.js';
import { fakeOmniFocus } from './fixtures/fake-omnifocus.js';

const id = (object: { id: { primaryKey: string } }) => object.id.primaryKey;
const names = (list: { name: string }[]) => list.map((item) => item.name);

async function failure<E extends Error = OmniFocusError>(promise: Promise<unknown>): Promise<E> {
  return promise.then(
    () => {
      throw new Error('Expected a rejection');
    },
    (error: E) => error
  );
}

/** Everything a full caller can read, for checking that a refused call changed nothing. */
async function snapshot(of: OmniFocus) {
  return JSON.stringify([
    await of.listTasks({ includeCompleted: true, includeDropped: true }),
    await of.listProjects({ includeDropped: true }),
    await of.listFolders({ includeDropped: true }),
    await of.listTags(),
    await of.listInboxTasks(),
  ]);
}

/**
 * The scope's root, Work, sits inside a folder outside the scope. Outside it
 * are another folder's project, a project at the library root, and an Inbox
 * task; one tag is carried both inside and outside.
 */
function world() {
  const fake = fakeOmniFocus();
  const { Folder, Project, Task, Tag } = fake;
  const outer = new Folder('Outer');
  const work = new Folder('Work', outer);
  const sub = new Folder('Sub', work);
  const plan = new Project('Plan', work);
  const nested = new Project('Nested', sub);
  const home = new Folder('Home');
  const secret = new Project('Secret', home);
  const loose = new Project('Loose');
  const shared = new Tag('Shared');
  const draft = new Task('Draft', plan);
  draft.addTag(shared);
  const step = new Task('Step', draft);
  const errand = new Task('Errand', secret);
  errand.addTag(shared);
  const inboxed = new Task('Inboxed');
  inboxed.addTag(shared);
  const stray = new Task('Stray', loose);
  const folders = [id(work)];
  return {
    ...fake,
    outer,
    work,
    sub,
    plan,
    nested,
    home,
    secret,
    loose,
    shared,
    draft,
    step,
    errand,
    inboxed,
    stray,
    writer: fake.of.forScope({ name: 'work', access: 'read-write', folders }),
    reader: fake.of.forScope({ name: 'work-read', access: 'read', folders }),
  };
}

const INBOX = 'The Inbox is outside this scope; it only accepts new tasks';
const LIBRARY = 'The library root is outside this scope; choose a folder inside it';

describe('a folder scope', () => {
  it('is the client itself for a full scope', () => {
    const { of } = fakeOmniFocus();
    expect(of.forScope({ name: 'muse', access: 'full' })).toBe(of);
  });

  it('reads only what lies inside its folders, with the root described as top level', async () => {
    const w = world();
    for (const client of [w.writer, w.reader]) {
      const tasks = await client.listTasks({ includeCompleted: true, includeDropped: true });
      expect(names(tasks)).toEqual(['Plan', 'Draft', 'Step', 'Nested']);
      expect(names(await client.listProjects({ includeDropped: true }))).toEqual([
        'Plan',
        'Nested',
      ]);
      const folders = await client.listFolders({ includeDropped: true });
      expect(folders).toMatchObject([
        { name: 'Work', parent: null, children: [{ name: 'Sub', parent: 'Work' }] },
      ]);
      expect(folders).toHaveLength(1);
      expect(await client.getFolder('Work')).toMatchObject({ parent: null, folderCount: 1 });
      expect(names(await client.searchTasks('r'))).toEqual(['Draft']);
      expect(await client.getTaskStats()).toMatchObject({ totalTasks: 4 });
      expect(await client.getProjectStats()).toMatchObject({ totalProjects: 2 });

      const everything = JSON.stringify([
        tasks,
        await client.listProjects({ includeDropped: true }),
        folders,
        await client.getTaskStats(),
        await client.getProjectStats(),
        await client.getTagStats(),
        await client.listTags(),
      ]);
      for (const outside of [w.outer, w.home, w.secret, w.loose, w.errand, w.inboxed, w.stray]) {
        expect(everything).not.toContain(outside.name);
        expect(everything).not.toContain(JSON.stringify(id(outside)));
      }
      expect(everything).not.toContain('Inbox');
    }
  });

  it('treats an object outside its folders exactly as one that does not exist', async () => {
    const w = world();
    const before = await snapshot(w.of);
    const writes = w.writes();
    const missing = 'zz-no-such-object';
    const attempts: Array<[(ref: string) => Promise<unknown>, string[]]> = [
      [
        (ref) => w.writer.getTask(ref),
        [id(w.errand), 'Errand', id(w.inboxed), 'Inboxed', id(w.stray), id(w.secret)],
      ],
      [(ref) => w.reader.getProject(ref), [id(w.secret), 'Secret', id(w.loose), 'Loose']],
      [(ref) => w.reader.getFolder(ref), [id(w.home), 'Home', id(w.outer), 'Outer']],
      [(ref) => w.reader.listTasks({ project: ref }), [id(w.secret), 'Secret', id(w.loose)]],
      [(ref) => w.reader.listProjects({ folder: ref }), [id(w.home), 'Home', 'Outer']],
      [(ref) => w.writer.updateTask(ref, { flagged: true }), [id(w.errand), 'Inboxed']],
      [(ref) => w.writer.deleteTask(ref), [id(w.errand), id(w.inboxed)]],
      [(ref) => w.writer.updateProject(ref, { sequential: true }), [id(w.secret), 'Loose']],
      [(ref) => w.writer.deleteProject(ref), [id(w.secret)]],
      [(ref) => w.writer.deleteFolder(ref), [id(w.home), 'Outer']],
      [
        (ref) => w.writer.createTask({ name: 'Leaked', project: ref }),
        [id(w.secret), 'Secret', id(w.loose)],
      ],
      [(ref) => w.writer.createTask({ name: 'Leaked', parent: ref }), [id(w.errand), 'Inboxed']],
      [(ref) => w.writer.updateTask(id(w.draft), { project: ref }), [id(w.secret)]],
      [(ref) => w.writer.updateTask(id(w.step), { parent: ref }), [id(w.errand), id(w.inboxed)]],
      [(ref) => w.writer.updateTask(id(w.draft), { before: ref }), [id(w.stray)]],
      [(ref) => w.writer.createProject({ name: 'Leaked', folder: ref }), [id(w.home), 'Outer']],
      [(ref) => w.writer.updateProject(id(w.plan), { folder: ref }), [id(w.home)]],
      [(ref) => w.writer.updateProject(id(w.plan), { after: ref }), [id(w.loose), 'Secret']],
      [(ref) => w.writer.createFolder('Leaked', ref), [id(w.home), 'Outer']],
    ];
    const shape = (error: OmniFocusError, ref: string) => ({
      name: error.name,
      code: error.code,
      statusCode: error.statusCode,
      changes: error.changes,
      message: error.message.replaceAll(ref, '<ref>'),
    });
    for (const [attempt, refs] of attempts) {
      const nothing = shape(await failure(attempt(missing)), missing);
      expect(nothing.code).toBe('not_found');
      for (const ref of refs) {
        expect(shape(await failure(attempt(ref)), ref)).toEqual(nothing);
      }
    }
    // A refusal that wrote and then undid the write would leave the snapshot alone.
    expect(w.writes()).toBe(writes);
    expect(await snapshot(w.of)).toBe(before);
  });

  it('resolves a shared name to the object inside, and lists only inside candidates', async () => {
    const w = world();
    const inside = new w.Task('Same', w.plan);
    const outside = new w.Task('Same', w.secret);
    expect((await w.reader.getTask('Same')).id).toBe(id(inside));
    expect((await failure(w.of.getTask('Same'))).code).toBe('ambiguous');
    const twin = new w.Task('Same', w.nested);
    const error = await failure(w.reader.getTask('Same'));
    expect(error.code).toBe('ambiguous');
    expect(error.message).toContain(id(twin));
    expect(error.message).not.toContain(id(outside));
  });

  it('refuses the Inbox, the library root, and its own roots before the first write', async () => {
    const w = world();
    const before = await snapshot(w.of);
    const writes = w.writes();
    const refusals: Array<[() => Promise<unknown>, string]> = [
      [() => w.writer.updateTask(id(w.draft), { project: null }), INBOX],
      [() => w.writer.updateTask(id(w.draft), { project: '' }), INBOX],
      [
        () => w.writer.updateTask(id(w.draft), { name: 'Moved', flagged: true, project: null }),
        INBOX,
      ],
      [() => w.writer.createProject({ name: 'Rootless' }), LIBRARY],
      [() => w.writer.createProject({ name: 'Rootless', folder: null }), LIBRARY],
      [() => w.writer.createProject({ name: 'Rootless', folder: '' }), LIBRARY],
      [() => w.writer.updateProject(id(w.plan), { folder: null }), LIBRARY],
      [() => w.writer.updateProject(id(w.plan), { name: 'Moved', folder: '' }), LIBRARY],
      [() => w.writer.createFolder('Rootless'), LIBRARY],
      [
        () => w.writer.deleteFolder(id(w.work)),
        'A folder that defines this scope cannot be deleted',
      ],
    ];
    for (const [attempt, message] of refusals) {
      expect(await failure(attempt())).toMatchObject({
        code: 'forbidden',
        statusCode: 403,
        changes: 'none',
        message,
      });
    }
    expect(w.writes()).toBe(writes);
    expect(await snapshot(w.of)).toBe(before);
  });

  it('refuses every operation whose subject lies outside any folder', async () => {
    const w = world();
    const before = await snapshot(w.of);
    const calls = (client: OmniFocus): Array<() => Promise<unknown>> => [
      () => client.listInboxTasks(),
      () => client.getInboxCount(),
      () => client.listPerspectives(),
      () => client.getPerspectiveTasks('Inbox'),
      () => client.getPerspectiveRules('anything'),
    ];
    const writes = (client: OmniFocus): Array<() => Promise<unknown>> => [
      () => client.createTag({ name: 'New tag' }),
      () => client.updateTag('Shared', { name: 'Renamed' }),
      () => client.deleteTag('Shared'),
    ];
    const written = w.writes();
    for (const attempt of [...calls(w.writer), ...writes(w.writer), ...calls(w.reader)]) {
      expect(await failure(attempt())).toMatchObject({ code: 'forbidden', changes: 'none' });
    }
    expect(w.frontWindow.perspective).toBeNull();
    expect(w.writes()).toBe(written);
    expect(await snapshot(w.of)).toBe(before);
  });

  it('refuses every write from a read scope without contacting OmniFocus', async () => {
    const w = world();
    const sent = w.execute.mock.calls.length;
    const writes: Array<() => Promise<unknown>> = [
      () => w.reader.createTask({ name: 'Nope', project: id(w.plan) }),
      () => w.reader.createTask({ name: 'Nope' }),
      () => w.reader.updateTask(id(w.draft), { flagged: true }),
      () => w.reader.deleteTask(id(w.step)),
      () => w.reader.createProject({ name: 'Nope', folder: id(w.work) }),
      () => w.reader.updateProject(id(w.plan), { sequential: true }),
      () => w.reader.deleteProject(id(w.nested)),
      () => w.reader.createFolder('Nope', id(w.work)),
      () => w.reader.deleteFolder(id(w.sub)),
      () => w.reader.createTag({ name: 'Nope' }),
      () => w.reader.updateTag('Shared', { name: 'Nope' }),
      () => w.reader.deleteTag('Shared'),
    ];
    for (const attempt of writes) {
      const error = await failure<OmniFocusCliError>(attempt());
      expect(error).toBeInstanceOf(OmniFocusCliError);
      expect(error).toMatchObject({
        statusCode: 403,
        message: 'This caller can read but not change OmniFocus',
      });
    }
    expect(w.execute.mock.calls.length).toBe(sent);
  });

  it('runs nothing for a script whose scope is malformed', async () => {
    const w = world();
    const before = await snapshot(w.of);
    const malformed: unknown[] = [
      null,
      {},
      [],
      'whole',
      { whole: false },
      { whole: 'true' },
      { whole: true, name: 'work', folders: [id(w.work)] },
      { name: 'Work', folders: [id(w.work)] },
      { name: 'work', folders: [''] },
      { name: 'work', folders: id(w.work) },
      { name: 'work', folders: [1] },
      { name: 'work' },
      { folders: [id(w.work)] },
      { name: 'work', folders: [id(w.work)], access: 'full' },
    ];
    for (const scope of malformed) {
      // The scope a view's scripts carry is private; this view carries one no caller could build.
      const view = Object.create(w.of) as OmniFocus;
      Object.assign(view, { scope });
      for (const attempt of [
        () => view.createTask({ name: 'Smuggled' }),
        () => view.listTasks(),
        () => view.listInboxTasks(),
      ]) {
        expect(await failure(attempt())).toMatchObject({
          code: 'forbidden',
          message: 'The request carries no valid scope; nothing was run',
        });
      }
    }
    expect(await snapshot(w.of)).toBe(before);
  });

  it('captures a task without a destination into the Inbox, marked, and cannot read it back', async () => {
    const w = world();
    const bare = await w.writer.createTask({ name: 'Captured' });
    const noted = await w.writer.createTask({
      name: 'Captured with note',
      note: 'First line\r\nCaptured through scope muse.\n',
      tags: ['Shared'],
      project: '',
    });
    expect(bare).toMatchObject({ name: 'Captured', note: 'Captured through scope work.' });
    expect(noted.note).toBe(
      'First line\nCaptured through scope muse.\nCaptured through scope work.'
    );
    const inbox = await w.of.listInboxTasks();
    expect(names(inbox)).toEqual(['Inboxed', 'Captured', 'Captured with note']);
    for (const task of [bare, noted]) {
      expect((await failure(w.writer.getTask(task.id))).code).toBe('not_found');
      expect((await failure(w.writer.updateTask(task.id, { flagged: true }))).code).toBe(
        'not_found'
      );
      expect((await failure(w.writer.deleteTask(task.id))).code).toBe('not_found');
    }
    expect(names(await w.writer.searchTasks('Captured'))).toEqual([]);
    expect(await w.writer.getTag('Shared')).toMatchObject({ taskCount: 1 });

    const full = await w.of.createTask({ name: 'Full capture', note: 'As written' });
    expect(full.note).toBe('As written');
  });

  it('counts a shared tag over its own tasks only', async () => {
    const w = world();
    const done = new w.Task('Done', w.plan);
    done.addTag(w.shared);
    done.markComplete(null);
    const dropped = new w.Task('Dropped', w.nested);
    dropped.addTag(w.shared);
    dropped.drop(false, null);
    const list = new w.Project('Errands', w.sub);
    list.containsSingletonActions = true;
    list.addTag(w.shared);

    expect(await w.of.getTag('Shared')).toMatchObject({ taskCount: 6 });
    const scoped = await w.reader.getTag('Shared');
    expect(scoped).toMatchObject({
      name: 'Shared',
      taskCount: 4,
      remainingTaskCount: 1,
      modified: null,
    });
    expect(await w.reader.listTags()).toEqual([scoped]);
    expect(await w.reader.getTagStats()).toMatchObject({
      totalTags: 1,
      tagsWithTasks: 1,
      mostUsedTags: [{ name: 'Shared', taskCount: 4 }],
    });
  });

  it('counts a tag the way the whole database does when everything lies inside', async () => {
    const { of, Folder, Project, Task, Tag } = fakeOmniFocus();
    const root = new Folder('Everything');
    const tag = new Tag('Tag');
    const other = new Tag('Other', tag);
    const project = new Project('Project', root);
    project.addTag(other);
    for (const name of ['One', 'Two', 'Three']) new Task(name, project).addTag(tag);
    const finished = new Task('Finished', new Project('Second', new Folder('Inner', root)));
    finished.addTag(other);
    finished.markComplete(null);

    const scoped = of.forScope({ name: 'all', access: 'read', folders: [id(root)] });
    const strip = (tags: Array<Record<string, unknown>>) =>
      tags.map(({ modified: _modified, lastActivity: _lastActivity, ...rest }) => rest);
    expect(strip(await scoped.listTags())).toEqual(strip(await of.listTags()));
    expect(strip(await scoped.listTags({ activeOnly: true }))).toEqual(
      strip(await of.listTags({ activeOnly: true }))
    );
  });

  it('merges nested and repeated roots, ignores missing ones, and guards each root', async () => {
    const w = world();
    const scoped = w.of.forScope({
      name: 'overlap',
      access: 'read-write',
      folders: ['zz-missing', id(w.sub), id(w.work), id(w.sub)],
    });
    expect(names(await scoped.listTasks())).toEqual(['Plan', 'Draft', 'Step', 'Nested']);
    expect(await scoped.listFolders()).toMatchObject([
      { name: 'Work', children: [{ name: 'Sub' }] },
    ]);
    expect(await scoped.getFolder('Sub')).toMatchObject({ parent: 'Work' });
    new w.Folder('Empty root', w.home);
    const empty = await w.of.getFolder('Empty root');
    const pinned = w.of.forScope({ name: 'empty', access: 'read-write', folders: [empty.id] });
    expect(await failure(pinned.deleteFolder(empty.id))).toMatchObject({ code: 'forbidden' });
    expect(await pinned.listTasks()).toEqual([]);
    const nowhere = w.of.forScope({ name: 'nowhere', access: 'read', folders: ['zz-missing'] });
    expect(await nowhere.listFolders()).toEqual([]);
    expect(await nowhere.listTasks()).toEqual([]);
  });

  it('writes inside its folders', async () => {
    const w = world();
    const created = await w.writer.createTask({
      name: 'New',
      project: id(w.nested),
      tags: ['Shared'],
    });
    expect(created).toMatchObject({ project: 'Nested', tags: ['Shared'] });
    const child = await w.writer.createTask({ name: 'Child', parent: created.id });
    expect(child.parentTaskId).toBe(created.id);
    expect(await w.writer.updateTask(id(w.step), { project: id(w.nested) })).toMatchObject({
      project: 'Nested',
    });
    expect(await w.writer.updateTask(created.id, { before: id(w.step) })).toMatchObject({
      id: created.id,
    });
    const project = await w.writer.createProject({ name: 'Fresh', folder: id(w.sub) });
    expect(project).toMatchObject({ folder: 'Sub' });
    expect(await w.writer.updateProject(project.id, { folder: id(w.work) })).toMatchObject({
      folder: 'Work',
    });
    expect(await w.writer.updateProject(project.id, { before: id(w.plan) })).toMatchObject({
      id: project.id,
    });
    expect(names(await w.writer.listProjects())).toEqual(['Fresh', 'Plan', 'Nested']);
    const folder = await w.writer.createFolder('Home', id(w.work));
    expect(folder).toMatchObject({ name: 'Home', parent: 'Work', alreadyExisted: false });
    expect(await w.writer.createFolder('Home', id(w.work))).toMatchObject({ alreadyExisted: true });
    expect(await w.writer.deleteFolder(folder.id)).toMatchObject({ deleted: true });
    expect(await w.writer.deleteTask(child.id)).toMatchObject({ deleted: true });
    expect(await w.writer.deleteProject(project.id)).toMatchObject({ deleted: true });
    expect(await w.of.getFolder('Home')).toMatchObject({ id: id(w.home) });
  });
});
