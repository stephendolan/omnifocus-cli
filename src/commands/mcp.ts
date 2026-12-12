import type { AddressInfo } from 'node:net';
import { Command, InvalidArgumentError, Option } from 'commander';
import packageJson from '../../package.json' with { type: 'json' };
import { parseNumber, withErrorHandling } from '../lib/command-utils.js';
import { OmniFocusCliError } from '../lib/errors.js';
import { outputJson } from '../lib/output.js';
import type { AccessScope } from '../lib/scope.js';
import { runMcpHttpServer } from '../mcp/http.js';
import { loadScopeTable, summarizeScopeTable, type ScopeTable } from '../mcp/scopes.js';
import { runMcpServer } from '../mcp/server.js';
import type { CapabilityMode } from '../mcp/capabilities.js';

const DEFAULT_HTTP_PORT = 3939;

// stdout carries the protocol in stdio mode, so server logs go to stderr.
function log(message: string): void {
  console.error(`${new Date().toISOString()} ${message}`);
}

function parsePort(value: string): number {
  const port = parseNumber(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new InvalidArgumentError('Port must be an integer from 0 to 65535.');
  }
  return port;
}

export function createMcpCommand(): Command {
  return new Command('mcp')
    .description('Run OmniFocus MCP server over stdio, or over HTTP with --http')
    .option(
      '--http [port]',
      `Serve Streamable HTTP at http://127.0.0.1:<port>/mcp (default ${DEFAULT_HTTP_PORT}; 0 picks a free port)`,
      parsePort
    )
    .option(
      '--allow-host <hostnames...>',
      'Also accept these Host names over HTTP, such as a Tailscale MagicDNS name'
    )
    .addOption(
      new Option('--mode <mode>', 'Tool capability mode')
        .choices(['full', 'read-only'])
        .default('full')
    )
    .addOption(
      new Option(
        '--access-team-domain <url>',
        'Require Cloudflare Access JWTs issued by this team'
      ).env('CF_ACCESS_TEAM_DOMAIN')
    )
    .addOption(
      new Option(
        '--access-audience <audience>',
        'Required Cloudflare Access application audience'
      ).env('CF_ACCESS_AUDIENCE')
    )
    .addOption(
      new Option(
        '--scopes <file>',
        'Give each Access caller the scope its entry in this file names, and refuse any other'
      ).env('OMNIFOCUS_MCP_SCOPES')
    )
    .option('--scope <name>', 'Serve every request under this entry of the scope file')
    .option('--check-scopes', 'Validate the scope file, print a summary, and exit')
    .action(
      withErrorHandling(
        async (options: {
          http?: number | true;
          allowHost?: string[];
          mode: CapabilityMode;
          accessTeamDomain?: string;
          accessAudience?: string;
          scopes?: string;
          scope?: string;
          checkScopes?: boolean;
        }) => {
          const accessRequested =
            options.accessTeamDomain !== undefined || options.accessAudience !== undefined;
          if (
            accessRequested &&
            (!options.accessTeamDomain || !options.accessAudience || options.http === undefined)
          ) {
            throw new OmniFocusCliError(
              'Cloudflare Access requires --http, --access-team-domain and --access-audience together',
              400
            );
          }
          if (
            (options.scope !== undefined || options.checkScopes) &&
            options.scopes === undefined
          ) {
            throw new OmniFocusCliError(
              '--scope and --check-scopes require --scopes or OMNIFOCUS_MCP_SCOPES',
              400
            );
          }
          const table: ScopeTable | undefined =
            options.scopes === undefined ? undefined : loadScopeTable(options.scopes);
          if (options.checkScopes) {
            outputJson(summarizeScopeTable(table!));
            return;
          }
          let scope: AccessScope | undefined;
          if (options.scope !== undefined) {
            if (accessRequested) {
              throw new OmniFocusCliError(
                '--scope cannot be combined with Cloudflare Access options',
                400
              );
            }
            scope = table!.named(options.scope);
            if (!scope)
              throw new OmniFocusCliError(
                `--scope names no entry in the scope file: ${options.scope}`,
                400
              );
          } else if (table && !accessRequested) {
            // Without Access there is no principal to look up, and so no scope to give.
            throw new OmniFocusCliError(
              '--scopes or OMNIFOCUS_MCP_SCOPES requires the Cloudflare Access options, or --scope',
              400
            );
          }
          if (options.http === undefined) {
            await runMcpServer({ mode: options.mode, scope, log });
            return;
          }
          const server = await runMcpHttpServer(
            options.http === true ? DEFAULT_HTTP_PORT : options.http,
            options.allowHost,
            {
              mode: options.mode,
              log,
              access: accessRequested
                ? {
                    teamDomain: options.accessTeamDomain!,
                    audience: options.accessAudience!,
                  }
                : undefined,
              scopes: scope ? undefined : table,
              scope,
            }
          );
          const { port } = server.address() as AddressInfo;
          const scoping = scope
            ? `scope ${scope.name}`
            : table
              ? `scopes ${table.entries.length}`
              : 'scopes off';
          log(
            `OmniFocus MCP server ${packageJson.version} listening on http://127.0.0.1:${port}/mcp (mode ${options.mode}, ${scoping})`
          );
        }
      )
    );
}
