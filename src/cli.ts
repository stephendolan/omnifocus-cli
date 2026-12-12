#!/usr/bin/env node

import { Command, CommanderError } from 'commander';
import { handleError, OmniFocusCliError } from './lib/errors.js';
import { setOutputOptions } from './lib/output.js';
import { createTaskCommand } from './commands/task.js';
import { createProjectCommand } from './commands/project.js';
import { createInboxCommand } from './commands/inbox.js';
import { createSearchCommand } from './commands/search.js';
import { createPerspectiveCommand } from './commands/perspective.js';
import { createTagCommand } from './commands/tag.js';
import { createFolderCommand } from './commands/folder.js';
import { createMcpCommand } from './commands/mcp.js';
import { createDoctorCommand } from './commands/doctor.js';

const program = new Command();

program
  .name('of')
  .description('A command-line interface for OmniFocus on macOS')
  .version(__VERSION__)
  .option('-c, --compact', 'Minified JSON output (single line)')
  .on('option:compact', () => setOutputOptions({ compact: true }));

program.addCommand(createTaskCommand());
program.addCommand(createProjectCommand());
program.addCommand(createInboxCommand());
program.addCommand(createSearchCommand());
program.addCommand(createPerspectiveCommand());
program.addCommand(createTagCommand());
program.addCommand(createFolderCommand());
program.addCommand(createMcpCommand());
program.addCommand(createDoctorCommand());

// Commands attached with addCommand do not inherit exit or output settings.
function configureCommand(command: Command): void {
  command.exitOverride().configureOutput({ outputError: () => {} });
  command.commands.forEach(configureCommand);
}

configureCommand(program);
program.parseAsync().catch((error: unknown) => {
  if (!(error instanceof CommanderError)) return handleError(error);
  if (error.exitCode === 0) return;
  const detail =
    error.code === 'commander.help' ? 'Missing command' : error.message.replace(/^error: /, '');
  handleError(new OmniFocusCliError(detail, 400));
});
