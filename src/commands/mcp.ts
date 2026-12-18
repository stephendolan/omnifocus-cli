import type { AddressInfo } from 'node:net';
import { Command, InvalidArgumentError, Option } from 'commander';
import packageJson from '../../package.json' with { type: 'json' };
import { OmniFocusCliError } from '../lib/errors.js';
import { parseNumber, withErrorHandling } from '../lib/command-utils.js';
import { runMcpHttpServer } from '../mcp/http.js';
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
    .action(
      withErrorHandling(
        async (options: {
          http?: number | true;
          allowHost?: string[];
          mode: CapabilityMode;
          accessTeamDomain?: string;
          accessAudience?: string;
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
          if (options.http === undefined) {
            await runMcpServer({ mode: options.mode, log });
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
            }
          );
          const { port } = server.address() as AddressInfo;
          log(
            `OmniFocus MCP server ${packageJson.version} listening on http://127.0.0.1:${port}/mcp (mode ${options.mode})`
          );
        }
      )
    );
}
