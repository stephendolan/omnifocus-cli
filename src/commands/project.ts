import { Command, Option } from 'commander';
import { outputJson } from '../lib/output.js';
import { parseBoolean, withErrorHandling } from '../lib/command-utils.js';
import { OmniFocus } from '../lib/omnifocus.js';
import type { ProjectFilters, UpdateProjectOptions } from '../types.js';

export function createProjectCommand(): Command {
  const command = new Command('project');
  command.description('Manage OmniFocus projects');

  command
    .command('list')
    .alias('ls')
    .description('List projects')
    .option('-f, --folder <name>', 'Filter by folder')
    .option('-s, --status <status>', 'Filter by status (active, on hold, dropped, done)')
    .option('--completed', 'Include completed projects')
    .option('-d, --dropped', 'Include dropped projects and projects in dropped folders')
    .action(
      withErrorHandling(async (options) => {
        const of = new OmniFocus();
        const filters: ProjectFilters = {
          includeDropped: options.dropped,
          includeCompleted: options.completed,
          ...(options.folder !== undefined && { folder: options.folder }),
          ...(options.status !== undefined && { status: options.status }),
        };
        const projects = await of.listProjects(filters);
        outputJson(projects);
      })
    );

  command
    .command('create <name>')
    .description('Create a new project')
    .option('-f, --folder <name>', 'Assign to folder')
    .option('--note <text>', 'Add note')
    .option('-t, --tag <tags...>', 'Add tags')
    .option('-s, --sequential', 'Make it a sequential project')
    .option('--status <status>', 'Set status (active, on hold, dropped, done)')
    .option('--type <type>', 'Project type: parallel, sequential, single-action')
    .option('--single-action-list', 'Use single-action list type')
    .option('--complete-with-last-action <true|false>', 'Set Complete with last action')
    .action(
      withErrorHandling(async (name, options) => {
        const of = new OmniFocus();
        const project = await of.createProject({
          name,
          note: options.note,
          folder: options.folder,
          tags: options.tag,
          sequential: options.sequential,
          type: options.type,
          singleActionList: options.singleActionList,
          completedByChildren: parseBoolean(
            options.completeWithLastAction,
            '--complete-with-last-action'
          ),
          status: options.status,
        });
        outputJson(project);
      })
    );

  command
    .command('update <idOrName>')
    .description('Update an existing project')
    .option('-n, --name <name>', 'Rename project')
    .addOption(new Option('--complete', 'Set status to done').conflicts('incomplete'))
    .option('--incomplete', 'Set status to active')
    .option('--note <text>', 'New note')
    .option('-f, --folder <name>', 'Move to folder')
    .option('--before <idOrName>', 'Move immediately before a sibling project')
    .option('--after <idOrName>', 'Move immediately after a sibling project')
    .option('-t, --tag <tags...>', 'Replace tags')
    .addOption(new Option('-s, --sequential', 'Make it sequential').conflicts('parallel'))
    .option('-p, --parallel', 'Make it parallel')
    .option('--status <status>', 'Set status (active, on hold, dropped, done)')
    .option('--type <type>', 'Project type: parallel, sequential, single-action')
    .option('--single-action-list', 'Use single-action list type')
    .option('--complete-with-last-action <true|false>', 'Set Complete with last action')
    .action(
      withErrorHandling(async (idOrName, options) => {
        const of = new OmniFocus();
        const updates: UpdateProjectOptions = {
          ...(options.complete && { completed: true }),
          ...(options.incomplete && { completed: false }),
          completedByChildren: parseBoolean(
            options.completeWithLastAction,
            '--complete-with-last-action'
          ),
          ...(options.type !== undefined && { type: options.type }),
          ...(options.singleActionList !== undefined && {
            singleActionList: options.singleActionList,
          }),
          ...(options.name !== undefined && { name: options.name }),
          ...(options.note !== undefined && { note: options.note }),
          ...(options.folder !== undefined && { folder: options.folder }),
          ...(options.before !== undefined && { before: options.before }),
          ...(options.after !== undefined && { after: options.after }),
          ...(options.tag && { tags: options.tag }),
          ...(options.sequential && { sequential: true }),
          ...(options.parallel && { sequential: false }),
          ...(options.status !== undefined && { status: options.status }),
        };
        const project = await of.updateProject(idOrName, updates);
        outputJson(project);
      })
    );

  command
    .command('delete <idOrName>')
    .alias('rm')
    .description('Delete a project')
    .action(
      withErrorHandling(async (idOrName) => {
        const of = new OmniFocus();
        const { id, name } = await of.deleteProject(idOrName);
        outputJson({ message: 'Project deleted successfully', id, name });
      })
    );

  command
    .command('view <idOrName>')
    .description('View project details')
    .action(
      withErrorHandling(async (idOrName) => {
        const of = new OmniFocus();
        const project = await of.getProject(idOrName);
        outputJson(project);
      })
    );

  command
    .command('stats')
    .description('Show project statistics')
    .action(
      withErrorHandling(async () => {
        const of = new OmniFocus();
        const stats = await of.getProjectStats();
        outputJson(stats);
      })
    );

  return command;
}
