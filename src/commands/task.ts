import { Command, Option } from 'commander';
import { outputJson } from '../lib/output.js';
import { parseBoolean, parseNumber, withErrorHandling } from '../lib/command-utils.js';
import { OmniFocus } from '../lib/omnifocus.js';
import { parseDateTime } from '../lib/dates.js';
import type { TaskFilters, UpdateTaskOptions } from '../types.js';

export function createTaskCommand(): Command {
  const command = new Command('task');
  command.description('Manage OmniFocus tasks');

  command
    .command('list')
    .alias('ls')
    .description('List tasks')
    .option('-f, --flagged', 'Show only flagged tasks')
    .option('-p, --project <name>', 'Filter by project')
    .option('-t, --tag <name>', 'Filter by tag')
    .option('-c, --completed', 'Include completed tasks')
    .action(
      withErrorHandling(async (options) => {
        const of = new OmniFocus();
        const filters: TaskFilters = {
          includeCompleted: options.completed,
          ...(options.flagged && { flagged: true }),
          ...(options.project !== undefined && { project: options.project }),
          ...(options.tag !== undefined && { tag: options.tag }),
        };
        const tasks = await of.listTasks(filters);
        outputJson(tasks);
      })
    );

  command
    .command('create <name>')
    .description('Create a new task')
    .option('-p, --project <name>', 'Assign to project')
    .option('--parent <idOrName>', 'Create under an existing task')
    .option('--note <text>', 'Add note')
    .option('-t, --tag <tags...>', 'Add tags')
    .option('-d, --due <date>', 'Set due date')
    .option('-D, --defer <date>', 'Set defer date')
    .option('-P, --planned <date>', 'Set planned date')
    .option('-f, --flagged', 'Flag the task')
    .option('--complete-with-last-action <true|false>', 'Set Complete with last action')
    .option('-e, --estimate <minutes>', 'Estimated time in minutes', parseNumber)
    .action(
      withErrorHandling(async (name, options) => {
        const of = new OmniFocus();
        const task = await of.createTask({
          name,
          note: options.note,
          project: options.project,
          parent: options.parent,
          tags: options.tag,
          due: options.due ? parseDateTime(options.due) : options.due,
          defer: options.defer ? parseDateTime(options.defer) : options.defer,
          planned: options.planned ? parseDateTime(options.planned) : options.planned,
          flagged: options.flagged,
          completedByChildren: parseBoolean(
            options.completeWithLastAction,
            '--complete-with-last-action'
          ),
          estimatedMinutes: options.estimate,
        });
        outputJson(task);
      })
    );

  command
    .command('update <idOrName>')
    .description('Update an existing task')
    .option('-n, --name <name>', 'New name')
    .option('--note <text>', 'New note')
    .option('-p, --project <name>', 'Move to project (empty clears to inbox)')
    .option('--parent <idOrName>', 'Move under an existing task')
    .addOption(
      new Option('--before <task-id>', 'Place before a sibling').conflicts([
        'after',
        'project',
        'complete',
        'incomplete',
        'drop',
        'undrop',
      ])
    )
    .addOption(
      new Option('--after <task-id>', 'Place after a sibling').conflicts([
        'before',
        'project',
        'complete',
        'incomplete',
        'drop',
        'undrop',
      ])
    )
    .option('-t, --tag <tags...>', 'Replace tags')
    .option('-d, --due <date>', 'Set due date')
    .option('-D, --defer <date>', 'Set defer date')
    .option('-P, --planned <date>', 'Set planned date')
    .addOption(new Option('-f, --flag', 'Flag the task').conflicts('unflag'))
    .option('-F, --unflag', 'Unflag the task')
    .addOption(new Option('-c, --complete', 'Mark as completed').conflicts('incomplete'))
    .option('-C, --incomplete', 'Mark as incomplete')
    .addOption(new Option('--drop', 'Mark as dropped').conflicts('undrop'))
    .option('--undrop', 'Restore a dropped task to active')
    .option('--complete-with-last-action <true|false>', 'Set Complete with last action')
    .option('-e, --estimate <minutes>', 'Estimated time in minutes', parseNumber)
    .action(
      withErrorHandling(async (idOrName, options) => {
        const of = new OmniFocus();
        const updates: UpdateTaskOptions = {
          ...(options.before !== undefined && { before: options.before }),
          ...(options.after !== undefined && { after: options.after }),
          ...(options.name !== undefined && { name: options.name }),
          ...(options.note !== undefined && { note: options.note }),
          ...(options.project !== undefined && { project: options.project }),
          ...(options.parent !== undefined && { parent: options.parent }),
          ...(options.tag && { tags: options.tag }),
          ...(options.due !== undefined && {
            due: options.due ? parseDateTime(options.due) : null,
          }),
          ...(options.defer !== undefined && {
            defer: options.defer ? parseDateTime(options.defer) : null,
          }),
          ...(options.planned !== undefined && {
            planned: options.planned ? parseDateTime(options.planned) : null,
          }),
          ...(options.flag && { flagged: true }),
          ...(options.unflag && { flagged: false }),
          ...(options.complete && { completed: true }),
          ...(options.incomplete && { completed: false }),
          completedByChildren: parseBoolean(
            options.completeWithLastAction,
            '--complete-with-last-action'
          ),
          ...(options.drop && { dropped: true }),
          ...(options.undrop && { dropped: false }),
          ...(options.estimate !== undefined && { estimatedMinutes: options.estimate }),
        };
        const task = await of.updateTask(idOrName, updates);
        outputJson(task);
      })
    );

  command
    .command('delete <idOrName>')
    .alias('rm')
    .description('Delete a task')
    .action(
      withErrorHandling(async (idOrName) => {
        const of = new OmniFocus();
        const { id, name } = await of.deleteTask(idOrName);
        outputJson({ message: 'Task deleted successfully', id, name });
      })
    );

  command
    .command('view <idOrName>')
    .description('View task details')
    .action(
      withErrorHandling(async (idOrName) => {
        const of = new OmniFocus();
        const task = await of.getTask(idOrName);
        outputJson(task);
      })
    );

  command
    .command('stats')
    .description('Show task statistics')
    .action(
      withErrorHandling(async () => {
        const of = new OmniFocus();
        const stats = await of.getTaskStats();
        outputJson(stats);
      })
    );

  return command;
}
