import { z } from 'zod';
import type { OmniFocus } from '../lib/omnifocus.js';
import {
  folderCreate,
  folderFilters,
  projectCreate,
  projectFilters,
  projectMutation,
  tagCreate,
  tagListOptions,
  tagUpdate,
  taskCreate,
  taskFilters,
  taskUpdate,
} from '../lib/mutations.js';
import { perspectiveRulesSchema } from '../lib/perspective-rules.js';

export interface ToolDefinition<Schema extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  /**
   * Whether read-only mode registers the tool. False for every tool that
   * writes, and for get_perspective_tasks, which switches the front window.
   */
  readOnly: boolean;
  /**
   * Whether a caller limited to folders is offered the tool. False for the
   * Inbox readers, the perspective tools, and the tag writes, whose subject
   * lies outside any folder.
   */
  scoped: boolean;
  inputSchema: Schema;
  run(of: OmniFocus, args: z.output<Schema>): Promise<unknown>;
}

function tool<Schema extends z.ZodType>(definition: ToolDefinition<Schema>): ToolDefinition {
  return definition as unknown as ToolDefinition;
}

const noArguments = z.strictObject({});
const reference = (description: string) =>
  z.strictObject({ idOrName: z.string().describe(description) });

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
    scoped: true,
    inputSchema: taskFilters,
    run: (of, filters) => of.listTasks(filters),
  }),
  tool({
    name: 'get_task',
    description:
      'Get a task by ID or unique name, including its parent, direct child IDs, and Complete with last action setting',
    readOnly: true,
    scoped: true,
    inputSchema: reference('Task ID or unique name'),
    run: (of, { idOrName }) => of.getTask(idOrName),
  }),
  tool({
    name: 'create_task',
    description: 'Create a task in the Inbox, in a project, or under an existing parent task',
    readOnly: false,
    scoped: true,
    inputSchema: taskCreate,
    run: (of, options) => of.createTask(options),
  }),
  tool({
    name: 'update_task',
    description:
      'Update task fields, move to the Inbox, a project, or a parent task, or reorder before/after an exact sibling task ID',
    readOnly: false,
    scoped: true,
    inputSchema: taskUpdate.safeExtend({ idOrName: z.string() }),
    run: (of, { idOrName, ...options }) => of.updateTask(idOrName, options),
  }),
  tool({
    name: 'delete_task',
    description: 'Delete a task',
    readOnly: false,
    scoped: true,
    inputSchema: reference('Task ID or unique name'),
    run: (of, { idOrName }) => of.deleteTask(idOrName),
  }),
  tool({
    name: 'search_tasks',
    description: 'Search tasks by name or note content',
    readOnly: true,
    scoped: true,
    inputSchema: z.strictObject({ query: z.string().describe('Search query') }),
    run: (of, { query }) => of.searchTasks(query),
  }),
  tool({
    name: 'get_task_stats',
    description: 'Get task statistics',
    readOnly: true,
    scoped: true,
    inputSchema: noArguments,
    run: (of) => of.getTaskStats(),
  }),
  tool({
    name: 'list_inbox',
    description: 'List remaining inbox tasks, including subtasks',
    readOnly: true,
    scoped: false,
    inputSchema: noArguments,
    run: (of) => of.listInboxTasks(),
  }),
  tool({
    name: 'get_inbox_count',
    description: 'Get the number of remaining inbox tasks',
    readOnly: true,
    scoped: false,
    inputSchema: noArguments,
    run: async (of) => ({ count: await of.getInboxCount() }),
  }),
  tool({
    name: 'list_projects',
    description: 'List projects with optional filtering',
    readOnly: true,
    scoped: true,
    inputSchema: projectFilters,
    run: (of, filters) => of.listProjects(filters),
  }),
  tool({
    name: 'get_project',
    description:
      'Get a project by ID or unique name, including its Complete with last action setting',
    readOnly: true,
    scoped: true,
    inputSchema: reference('Project ID or unique name'),
    run: (of, { idOrName }) => of.getProject(idOrName),
  }),
  tool({
    name: 'create_project',
    description: 'Create a project with folder and parallel, sequential, or single-action type',
    readOnly: false,
    scoped: true,
    inputSchema: projectCreate,
    run: (of, options) => of.createProject(options),
  }),
  tool({
    name: 'update_project',
    description:
      'Update project fields or reorder relative to a sibling project. Use one of before or after, without folder, status, or completed.',
    readOnly: false,
    scoped: true,
    inputSchema: projectMutation.safeExtend({ idOrName: z.string() }),
    run: (of, { idOrName, ...options }) => of.updateProject(idOrName, options),
  }),
  tool({
    name: 'complete_project',
    description: 'Mark a project as done and return the updated project with its completion state',
    readOnly: false,
    scoped: true,
    inputSchema: reference('Project ID or unique name'),
    run: async (of, { idOrName }) => {
      const project = await of.updateProject(idOrName, { completed: true });
      return { ...project, completed: project.status === 'done' };
    },
  }),
  tool({
    name: 'delete_project',
    description: 'Delete a project',
    readOnly: false,
    scoped: true,
    inputSchema: reference('Project ID or unique name'),
    run: (of, { idOrName }) => of.deleteProject(idOrName),
  }),
  tool({
    name: 'get_project_stats',
    description: 'Get project statistics',
    readOnly: true,
    scoped: true,
    inputSchema: noArguments,
    run: (of) => of.getProjectStats(),
  }),
  tool({
    name: 'list_perspectives',
    description: 'List all available perspectives',
    readOnly: true,
    scoped: false,
    inputSchema: noArguments,
    run: (of) => of.listPerspectives(),
  }),
  tool({
    name: 'get_perspective_rules',
    description: 'Read a custom perspective rule archive as structured JSON',
    readOnly: true,
    scoped: false,
    inputSchema: reference('Custom perspective identifier or exact name'),
    run: (of, { idOrName }) => of.getPerspectiveRules(idOrName),
  }),
  tool({
    name: 'update_perspective_rules',
    description: 'Replace a custom perspective rule archive with a complete JSON definition',
    readOnly: false,
    scoped: false,
    inputSchema: z.strictObject({
      idOrName: z.string().describe('Custom perspective identifier or exact name'),
      definition: perspectiveRulesSchema.describe(
        'Complete rule archive returned by get_perspective_rules'
      ),
    }),
    run: (of, { idOrName, definition }) => of.updatePerspectiveRules(idOrName, definition),
  }),
  tool({
    name: 'get_perspective_tasks',
    description: 'Get tasks from a specific perspective',
    readOnly: false,
    scoped: false,
    inputSchema: z.strictObject({
      name: z.string().describe('Perspective name (e.g., Inbox, Flagged, or custom perspective)'),
    }),
    run: (of, { name }) => of.getPerspectiveTasks(name),
  }),
  tool({
    name: 'list_tags',
    description: 'List all tags with optional filtering and sorting',
    readOnly: true,
    scoped: true,
    inputSchema: tagListOptions,
    run: (of, options) => of.listTags(options),
  }),
  tool({
    name: 'get_tag',
    description: 'Get a specific tag by ID or name',
    readOnly: true,
    scoped: true,
    inputSchema: reference('Tag ID, name, or path (e.g., "Parent/Child")'),
    run: (of, { idOrName }) => of.getTag(idOrName),
  }),
  tool({
    name: 'create_tag',
    description: 'Create a new tag',
    readOnly: false,
    scoped: false,
    inputSchema: tagCreate,
    run: (of, options) => of.createTag(options),
  }),
  tool({
    name: 'update_tag',
    description: 'Update tag fields or parent by ID, unique name, or path; null moves to root',
    readOnly: false,
    scoped: false,
    inputSchema: tagUpdate.safeExtend({ idOrName: z.string() }),
    run: (of, { idOrName, ...options }) => of.updateTag(idOrName, options),
  }),
  tool({
    name: 'delete_tag',
    description: 'Delete a tag',
    readOnly: false,
    scoped: false,
    inputSchema: reference('Tag ID, name, or path'),
    run: (of, { idOrName }) => of.deleteTag(idOrName),
  }),
  tool({
    name: 'get_tag_stats',
    description: 'Get tag statistics',
    readOnly: true,
    scoped: true,
    inputSchema: noArguments,
    run: (of) => of.getTagStats(),
  }),
  tool({
    name: 'list_folders',
    description: 'List all folders',
    readOnly: true,
    scoped: true,
    inputSchema: folderFilters,
    run: (of, filters) => of.listFolders(filters),
  }),
  tool({
    name: 'get_folder',
    description: 'Get a specific folder by ID or unique name',
    readOnly: true,
    scoped: true,
    inputSchema: z.strictObject({
      idOrName: z.string().describe('Folder ID or unique name'),
      includeDropped: z.boolean().optional().describe('Include dropped children'),
    }),
    run: (of, { idOrName, includeDropped }) => of.getFolder(idOrName, { includeDropped }),
  }),
  tool({
    name: 'create_folder',
    description:
      'Create or reuse a folder with an exact name under the selected parent or library root',
    readOnly: false,
    scoped: true,
    inputSchema: folderCreate,
    run: (of, { name, parent }) => of.createFolder(name, parent),
  }),
  tool({
    name: 'delete_folder',
    description: 'Delete an empty folder',
    readOnly: false,
    scoped: true,
    inputSchema: reference('Folder ID or unique name'),
    run: (of, { idOrName }) => of.deleteFolder(idOrName),
  }),
];
