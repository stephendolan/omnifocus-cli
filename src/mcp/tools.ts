import { z } from 'zod';
import type { Task, Project } from '../types.js';
import type { OmniFocus } from '../lib/omnifocus.js';
import {
  folderCreate,
  folderFilters,
  folderUpdate,
  mcpProjectCreate,
  projectFilters,
  projectEdit,
  tagCreate,
  tagListOptions,
  tagUpdate,
  taskCreate,
  taskFilters,
  taskEdit,
} from '../lib/mutations.js';
import { perspectiveRulesSchema } from '../lib/perspective-rules.js';

export interface ToolDefinition<Schema extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  /**
   * Whether read-only mode registers the tool. False for every tool that
   * writes, and for list_perspective_tasks, which switches the front window.
   */
  readOnly: boolean;
  inputSchema: Schema;
  run(of: OmniFocus, args: z.output<Schema>): Promise<unknown>;
}

function tool<Schema extends z.ZodType>(definition: ToolDefinition<Schema>): ToolDefinition {
  return definition as unknown as ToolDefinition;
}

const noArguments = z.strictObject({});
const reference = (description: string) =>
  z.strictObject({ idOrName: z.string().min(1).describe(description) });

function taskResult({ completed, dropped, ...task }: Task) {
  return { ...task, status: completed ? 'completed' : dropped ? 'dropped' : 'active' };
}

function projectResult({
  status,
  sequential: _sequential,
  singleActionList: _singleActionList,
  ...project
}: Project) {
  return { ...project, status: status === 'done' ? 'completed' : status };
}

function taskAction(
  name: string,
  description: string,
  changes: { completed?: boolean; dropped?: boolean }
) {
  return tool({
    name,
    description,
    readOnly: false,
    inputSchema: reference('Task ID or unique name'),
    run: async (of, { idOrName }) => taskResult(await of.updateTask(idOrName, changes)),
  });
}

function projectAction(name: string, description: string, status: Project['status']) {
  return tool({
    name,
    description,
    readOnly: false,
    inputSchema: reference('Project ID or unique name'),
    run: async (of, { idOrName }) => projectResult(await of.updateProject(idOrName, { status })),
  });
}

/**
 * Every OmniFocus-backed tool, in the order tools/list reports them. The server
 * registers tools from this list and search_tools searches it, so a name,
 * description, schema, and capability are each stated once.
 */
export const TOOLS: ToolDefinition[] = [
  tool({
    name: 'list_tasks',
    description: 'List tasks with optional filtering',
    readOnly: true,
    inputSchema: taskFilters,
    run: async (of, filters) => (await of.listTasks(filters)).map(taskResult),
  }),
  tool({
    name: 'get_task',
    description:
      'Get a task by ID or unique name, including its parent, direct child IDs, and Complete with last action setting',
    readOnly: true,
    inputSchema: reference('Task ID or unique name'),
    run: async (of, { idOrName }) => taskResult(await of.getTask(idOrName)),
  }),
  tool({
    name: 'create_task',
    description: 'Create a task in the Inbox, in a project, or under an existing parent task',
    readOnly: false,
    inputSchema: taskCreate,
    run: async (of, options) => taskResult(await of.createTask(options)),
  }),
  tool({
    name: 'update_task',
    description:
      'Update task fields, move to the Inbox, a project, or a parent task, or reorder before/after an exact sibling task ID',
    readOnly: false,
    inputSchema: taskEdit.safeExtend({ idOrName: z.string().min(1) }),
    run: async (of, { idOrName, ...options }) => taskResult(await of.updateTask(idOrName, options)),
  }),
  taskAction('complete_task', 'Finish a task. Repeating tasks cannot be completed here.', {
    completed: true,
  }),
  taskAction('drop_task', 'Drop a task and retain its history. Future occurrences continue.', {
    dropped: true,
  }),
  taskAction(
    'reopen_task',
    'Reopen, restore or undrop a task. Mark it incomplete without reactivating ancestors.',
    { completed: false, dropped: false }
  ),
  tool({
    name: 'delete_task',
    description: 'Delete a task and its children. Use drop_task to keep history.',
    readOnly: false,
    inputSchema: reference('Task ID or unique name'),
    run: (of, { idOrName }) => of.deleteTask(idOrName),
  }),
  tool({
    name: 'search_tasks',
    description: 'Search remaining tasks by name or note content',
    readOnly: true,
    inputSchema: z.strictObject({ query: z.string().describe('Search query') }),
    run: async (of, { query }) => (await of.searchTasks(query)).map(taskResult),
  }),
  tool({
    name: 'get_task_stats',
    description: 'Get task statistics',
    readOnly: true,
    inputSchema: noArguments,
    run: (of) => of.getTaskStats(),
  }),
  tool({
    name: 'list_inbox',
    description: 'List remaining inbox tasks, including subtasks',
    readOnly: true,
    inputSchema: noArguments,
    run: async (of) => (await of.listInboxTasks()).map(taskResult),
  }),
  tool({
    name: 'get_inbox_count',
    description: 'Get the number of remaining inbox tasks',
    readOnly: true,
    inputSchema: noArguments,
    run: async (of) => ({ count: await of.getInboxCount() }),
  }),
  tool({
    name: 'list_projects',
    description: 'List projects with optional filtering',
    readOnly: true,
    inputSchema: projectFilters.extend({
      status: z
        .enum(['active', 'on hold', 'completed', 'dropped'])
        .optional()
        .describe('Exact status overrides inclusion flags'),
    }),
    run: async (of, { status, ...filters }) =>
      (await of.listProjects({ ...filters, status: status === 'completed' ? 'done' : status })).map(
        projectResult
      ),
  }),
  tool({
    name: 'get_project',
    description:
      'Get a project by ID or unique name, including its Complete with last action setting',
    readOnly: true,
    inputSchema: reference('Project ID or unique name'),
    run: async (of, { idOrName }) => projectResult(await of.getProject(idOrName)),
  }),
  tool({
    name: 'create_project',
    description: 'Create a project with folder and parallel, sequential, or single-action type',
    readOnly: false,
    inputSchema: mcpProjectCreate,
    run: async (of, options) => projectResult(await of.createProject(options)),
  }),
  tool({
    name: 'update_project',
    description:
      'Edit project fields, move to a folder, or reorder before or after a sibling project.',
    readOnly: false,
    inputSchema: projectEdit.safeExtend({ idOrName: z.string().min(1) }),
    run: async (of, { idOrName, ...options }) =>
      projectResult(await of.updateProject(idOrName, options)),
  }),
  projectAction('complete_project', 'Finish a project and mark it completed.', 'done'),
  projectAction('drop_project', 'Drop a project and retain its history.', 'dropped'),
  projectAction(
    'reopen_project',
    'Reopen, restore, undrop or reactivate a completed, dropped or held project.',
    'active'
  ),
  projectAction('hold_project', 'Pause a project by putting it on hold.', 'on hold'),
  tool({
    name: 'delete_project',
    description: 'Delete a project and its tasks. Use drop_project to keep history.',
    readOnly: false,
    inputSchema: reference('Project ID or unique name'),
    run: (of, { idOrName }) => of.deleteProject(idOrName),
  }),
  tool({
    name: 'get_project_stats',
    description: 'Get project statistics',
    readOnly: true,
    inputSchema: noArguments,
    run: (of) => of.getProjectStats(),
  }),
  tool({
    name: 'list_perspectives',
    description: 'List all available perspectives',
    readOnly: true,
    inputSchema: noArguments,
    run: (of) => of.listPerspectives(),
  }),
  tool({
    name: 'get_perspective_rules',
    description: 'Read a custom perspective rule archive as structured JSON',
    readOnly: true,
    inputSchema: reference('Custom perspective identifier or exact name'),
    run: (of, { idOrName }) => of.getPerspectiveRules(idOrName),
  }),
  tool({
    name: 'update_perspective_rules',
    description: 'Replace a custom perspective rule archive with a complete JSON definition',
    readOnly: false,
    inputSchema: z.strictObject({
      idOrName: z.string().min(1).describe('Custom perspective identifier or exact name'),
      definition: perspectiveRulesSchema.describe(
        'Complete rule archive returned by get_perspective_rules'
      ),
    }),
    run: (of, { idOrName, definition }) => of.updatePerspectiveRules(idOrName, definition),
  }),
  tool({
    name: 'list_perspective_tasks',
    description: 'List tasks in a perspective. Switches the front OmniFocus window.',
    readOnly: false,
    inputSchema: reference('Perspective ID or unique name'),
    run: async (of, { idOrName }) => (await of.getPerspectiveTasks(idOrName)).map(taskResult),
  }),
  tool({
    name: 'list_tags',
    description: 'List all tags with optional filtering and sorting',
    readOnly: true,
    inputSchema: tagListOptions,
    run: (of, options) => of.listTags(options),
  }),
  tool({
    name: 'get_tag',
    description: 'Get a specific tag by ID or name',
    readOnly: true,
    inputSchema: reference('Tag ID, name, or path (e.g., "Parent/Child")'),
    run: (of, { idOrName }) => of.getTag(idOrName),
  }),
  tool({
    name: 'create_tag',
    description: 'Create a new tag',
    readOnly: false,
    inputSchema: tagCreate,
    run: (of, options) => of.createTag(options),
  }),
  tool({
    name: 'update_tag',
    description:
      'Rename, move, drop, hold or reactivate a tag. A null parent moves it to the root.',
    readOnly: false,
    inputSchema: tagUpdate.extend({ idOrName: z.string().min(1) }),
    run: (of, { idOrName, ...options }) => of.updateTag(idOrName, options),
  }),
  tool({
    name: 'delete_tag',
    description: 'Delete a tag. Set status to dropped with update_tag to retain it.',
    readOnly: false,
    inputSchema: reference('Tag ID, name, or path'),
    run: (of, { idOrName }) => of.deleteTag(idOrName),
  }),
  tool({
    name: 'get_tag_stats',
    description: 'Get tag statistics',
    readOnly: true,
    inputSchema: noArguments,
    run: (of) => of.getTagStats(),
  }),
  tool({
    name: 'list_folders',
    description: 'List all folders',
    readOnly: true,
    inputSchema: folderFilters,
    run: (of, filters) => of.listFolders(filters),
  }),
  tool({
    name: 'get_folder',
    description: 'Get a specific folder by ID or unique name',
    readOnly: true,
    inputSchema: z.strictObject({
      idOrName: z.string().min(1).describe('Folder ID or unique name'),
      includeDropped: z.boolean().optional().describe('Include dropped children'),
    }),
    run: (of, { idOrName, includeDropped }) => of.getFolder(idOrName, { includeDropped }),
  }),
  tool({
    name: 'create_folder',
    description:
      'Create or reuse a folder with an exact name under the selected parent or library root',
    readOnly: false,
    inputSchema: folderCreate,
    run: async (of, { name, parent }) => {
      const { alreadyExisted: _alreadyExisted, ...folder } = await of.createFolder(name, parent);
      return folder;
    },
  }),
  tool({
    name: 'update_folder',
    description:
      'Rename or move a folder, drop it or reactivate it. Dropping hides its contents from remaining work.',
    readOnly: false,
    inputSchema: folderUpdate.extend({ idOrName: z.string().min(1) }),
    run: (of, { idOrName, ...changes }) => of.updateFolder(idOrName, changes),
  }),
  tool({
    name: 'delete_folder',
    description: 'Delete an empty folder',
    readOnly: false,
    inputSchema: reference('Folder ID or unique name'),
    run: (of, { idOrName }) => of.deleteFolder(idOrName),
  }),
];
