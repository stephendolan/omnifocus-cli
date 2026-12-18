import { Command } from 'commander';
import { outputJson } from '../lib/output.js';
import { withErrorHandling } from '../lib/command-utils.js';
import { OmniFocus } from '../lib/omnifocus.js';
import type { FolderFilters } from '../types.js';

export function createFolderCommand(): Command {
  const command = new Command('folder');
  command.description('Manage OmniFocus folders');

  command
    .command('create <name>')
    .description('Create or reuse a folder under the selected parent')
    .option('--parent <idOrName>', 'Parent folder ID or unique name')
    .action(
      withErrorHandling(async (name, options) => {
        const of = new OmniFocus();
        const folder = await of.createFolder(name, options.parent);
        outputJson(folder);
      })
    );

  command
    .command('list')
    .alias('ls')
    .description('List top-level folders with nested children')
    .option('-d, --dropped', 'Include dropped folders')
    .action(
      withErrorHandling(async (options) => {
        const of = new OmniFocus();
        const folders = await of.listFolders({ includeDropped: options.dropped });
        outputJson(folders);
      })
    );

  command
    .command('view <idOrName>')
    .description('View folder details and children')
    .option('-d, --dropped', 'Include dropped child folders')
    .action(
      withErrorHandling(async (idOrName, options) => {
        const of = new OmniFocus();
        const filters: FolderFilters = { includeDropped: options.dropped };
        const folder = await of.getFolder(idOrName, filters);
        outputJson(folder);
      })
    );

  command
    .command('update <idOrName>')
    .description('Rename, move, drop or reactivate a folder')
    .option('--name <name>', 'New folder name')
    .option('--parent <idOrName>', 'Parent folder or empty string for library root')
    .option('--status <status>', 'active or dropped')
    .action(
      withErrorHandling(async (idOrName, options) => {
        outputJson(
          await new OmniFocus().updateFolder(idOrName, {
            name: options.name,
            parent: options.parent === '' ? null : options.parent,
            status: options.status,
          })
        );
      })
    );

  command
    .command('delete <idOrName>')
    .description('Delete an empty folder')
    .action(
      withErrorHandling(async (idOrName) => {
        outputJson(await new OmniFocus().deleteFolder(idOrName));
      })
    );

  return command;
}
