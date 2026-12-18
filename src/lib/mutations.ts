import { z } from 'zod';
import { OmniFocusCliError } from './errors.js';
import { parseDateTime } from './dates.js';

export const projectStatus = z.enum(['active', 'on hold', 'dropped', 'done']);
const tagStatus = z.enum(['active', 'on hold', 'dropped']);
const location = z.string().nullable().optional();
const name = z.string().min(1);
const completedByChildren = z
  .boolean()
  .optional()
  .describe('Complete with last action. Omit to leave the setting alone.');
const date = z
  .string()
  .nullable()
  .optional()
  .transform((value, ctx) => {
    if (!value) return value;
    try {
      return parseDateTime(value);
    } catch {
      ctx.addIssue({ code: 'custom', message: `Invalid date: ${value}` });
      return z.NEVER;
    }
  });
const taskFields = {
  name: name.optional(),
  note: z.string().optional(),
  project: location,
  parent: name.optional().describe('Parent task ID or unique name, in the Inbox or a project'),
  tags: z.array(z.string()).optional(),
  defer: date,
  due: date,
  planned: date,
  flagged: z.boolean().optional(),
  completedByChildren,
  estimatedMinutes: z.number().int().nonnegative().optional(),
};
const projectFields = {
  name: name.optional(),
  note: z.string().optional(),
  folder: location,
  sequential: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  status: projectStatus.optional(),
  type: z.enum(['parallel', 'sequential', 'single-action']).optional(),
  singleActionList: z.boolean().optional(),
  completedByChildren: completedByChildren.describe(
    'Complete with last action. Unavailable for single-action lists. Omit to leave the setting alone.'
  ),
};
function projectConflicts(value: z.infer<typeof projectUpdate>, ctx: z.RefinementCtx) {
  if (
    value.completed !== undefined &&
    value.status !== undefined &&
    value.status !== (value.completed ? 'done' : 'active')
  ) {
    ctx.addIssue({ code: 'custom', message: 'Conflicting status and completed arguments' });
  }
  if (
    (value.type !== undefined &&
      value.singleActionList !== undefined &&
      value.singleActionList !== (value.type === 'single-action')) ||
    (value.type !== undefined &&
      value.sequential !== undefined &&
      value.sequential !== (value.type === 'sequential')) ||
    (value.singleActionList === true && value.sequential === true)
  ) {
    ctx.addIssue({ code: 'custom', message: 'Conflicting project type arguments' });
  }
}
function taskPlacementConflicts(
  value: { parent?: string; project?: string | null },
  ctx: z.RefinementCtx
) {
  if (value.parent !== undefined && value.project !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'Placement cannot combine parent and project' });
  }
}

export const taskCreate = z
  .strictObject({ ...taskFields, name })
  .superRefine(taskPlacementConflicts);
const taskMutation = z.strictObject({
  ...taskFields,
  completed: z.boolean().optional(),
  dropped: z.boolean().optional(),
  before: z.string().min(1).optional(),
  after: z.string().min(1).optional(),
});
function taskConflicts(value: z.infer<typeof taskMutation>, ctx: z.RefinementCtx) {
  taskPlacementConflicts(value, ctx);
  if (
    (value.before !== undefined && value.after !== undefined) ||
    ((value.before !== undefined || value.after !== undefined) &&
      (value.project !== undefined ||
        value.parent !== undefined ||
        value.completed !== undefined ||
        value.dropped !== undefined))
  ) {
    ctx.addIssue({
      code: 'custom',
      message: 'Ordering cannot combine before/after or parent/project/completed/dropped arguments',
    });
  }
}
export const taskUpdate = taskMutation.superRefine(taskConflicts);
export const taskEdit = taskMutation
  .omit({ completed: true, dropped: true })
  .superRefine(taskConflicts);
const projectUpdate = z.strictObject({
  ...projectFields,
  completed: z.boolean().optional(),
  before: name
    .optional()
    .describe('Place immediately before a sibling project by ID or unique name'),
  after: name.optional().describe('Place immediately after a sibling project by ID or unique name'),
});
function projectEditConflicts(value: z.infer<typeof projectUpdate>, ctx: z.RefinementCtx) {
  projectConflicts(value, ctx);
  if (
    (value.before !== undefined && value.after !== undefined) ||
    ((value.before !== undefined || value.after !== undefined) &&
      (value.folder !== undefined || value.status !== undefined || value.completed !== undefined))
  ) {
    ctx.addIssue({
      code: 'custom',
      message: 'Ordering cannot combine before/after or folder/status/completed arguments',
    });
  }
}
export const projectMutation = projectUpdate.superRefine(projectEditConflicts);
const projectCreation = z.strictObject({ ...projectFields, name });
export const projectCreate = projectCreation.superRefine(projectConflicts);
const projectState = { status: true, sequential: true, singleActionList: true } as const;
export const projectEdit = projectUpdate
  .omit({ ...projectState, completed: true })
  .superRefine(projectEditConflicts);
export const mcpProjectCreate = projectCreation.omit(projectState);
export const tagCreate = z.strictObject({
  name,
  parent: location,
  status: tagStatus.optional(),
});
export const tagUpdate = z.strictObject({
  name: name.optional(),
  status: tagStatus.optional(),
  parent: location,
});
export const folderUpdate = z.strictObject({
  name: name.optional(),
  parent: name
    .nullable()
    .optional()
    .describe('Parent folder ID or unique name, or null for the library root'),
  status: z.enum(['active', 'dropped']).optional(),
});
export const folderCreate = z.strictObject({
  name: name.describe('Folder name (exact match among direct children)'),
  parent: name.optional().describe('Parent folder ID or unique name; omit for the library root'),
});

// Read arguments. The MCP tools and the library parse the same schemas, so a
// filter the CLI passes is checked exactly as a tool argument is. A filter is
// a non-empty string: null and "" would otherwise read as "no filter" and
// return everything.
export const taskFilters = z.strictObject({
  includeCompleted: z.boolean().optional().describe('Include completed tasks'),
  includeDropped: z.boolean().optional().describe('Include dropped tasks'),
  flagged: z
    .boolean()
    .optional()
    .describe('Only flagged tasks, leaving out those OmniFocus reports as blocked'),
  project: name.optional().describe('Filter by project ID or unique name'),
  tag: name.optional().describe('Filter by tag ID, name, or path'),
});
export const projectFilters = z.strictObject({
  includeCompleted: z.boolean().optional().describe('Include completed projects'),
  includeDropped: z
    .boolean()
    .optional()
    .describe('Include dropped projects and projects in dropped folders'),
  status: projectStatus.optional().describe('Filter by status'),
  folder: name.optional().describe('Filter by folder ID or name'),
});
export const tagListOptions = z.strictObject({
  unusedDays: z
    .number()
    .nonnegative()
    .optional()
    .describe('Only show tags unused for this many days'),
  sortBy: z.enum(['name', 'usage', 'activity']).optional().describe('Sort order'),
  activeOnly: z.boolean().optional().describe('Only count active tasks'),
});
export const folderFilters = z.strictObject({
  includeDropped: z.boolean().optional().describe('Include dropped folders'),
});

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => (issue.path.length ? `${issue.path.join('.')}: ` : '') + issue.message)
    .join('; ');
}

/** Parses arguments before OmniFocus is contacted, so a bad value never reaches a script. */
export function parseArguments<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new OmniFocusCliError(`Invalid arguments: ${describeIssues(result.error)}`, 400);
  }
  return result.data;
}

export function parseMutation<T extends z.ZodType>(
  schema: T,
  input: unknown,
  update = false
): z.output<T> {
  const data = parseArguments(schema, input);
  if (update && !Object.values(data as object).some((value) => value !== undefined)) {
    throw new OmniFocusCliError('An update requires at least one supported change', 400);
  }
  return data;
}
