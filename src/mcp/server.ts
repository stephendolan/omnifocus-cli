import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, type Icon } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import packageJson from '../../package.json' with { type: 'json' };
import { errorResponse } from '../lib/errors.js';
import { createExecutionGate, type Execute } from '../lib/execution-gate.js';
import { OmniFocus } from '../lib/omnifocus.js';
import { isFolderScope, type AccessScope, type FolderScope } from '../lib/scope.js';
import { isAvailable, type CapabilityMode } from './capabilities.js';
import { loadMcpIcons } from './icons.js';
import { TOOLS } from './tools.js';

export interface McpServerOptions {
  mode?: CapabilityMode;
  /** What the caller may reach. Absent means the whole database. */
  scope?: AccessScope;
  icons?: Icon[];
  omniFocus?: OmniFocus;
  /** Admits operations to OmniFocus. A listener shares one gate across its requests. */
  execute?: Execute;
  /**
   * Receives one line per failed tool call and per change in bridge health,
   * and one per call of any kind from a caller limited to folders.
   */
  log?: (message: string) => void;
}

function jsonResponse(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

/** What a caller limited to folders is told about its limits when it connects. */
function scopeInstructions(scope: FolderScope, writes: boolean): string {
  const count = scope.folders.length;
  const folders = count === 1 ? 'one OmniFocus folder' : `${count} OmniFocus folders`;
  const reach = writes
    ? 'You can read and change them.'
    : 'You can read them but not change anything.';
  const capture = writes
    ? ' A task created without a project or parent goes to the Inbox, marked with this scope, and cannot be read back.'
    : '';
  return (
    `This connection reaches ${folders} and everything inside, and nothing else: ` +
    `whatever is outside does not exist here. ${reach} Call list_folders to see them.${capture} ` +
    'The Inbox cannot be read, perspectives are unavailable, and tags can be read and assigned ' +
    'but not created, changed, or deleted.'
  );
}

/**
 * Logs each call the SDK answers without reaching a tool handler: a tool the
 * caller does not have, or arguments the tool's schema rejects. It must be
 * installed before the first tool registers, which is when the SDK sets its
 * tools/call handler. The SDK hands each call's `extra` object to the tool
 * handler, so a call whose `extra` never reached `handled` was rejected.
 */
function logRejectedCalls(
  server: McpServer,
  registered: ReadonlySet<string>,
  handled: WeakSet<object>,
  log: (message: string) => void
) {
  type Handler = (request: { params: { name: string } }, extra: object) => Promise<unknown>;
  const lowLevel = server.server;
  const install = lowLevel.setRequestHandler.bind(lowLevel) as (
    schema: unknown,
    handler: Handler
  ) => void;
  lowLevel.setRequestHandler = ((schema: unknown, handler: Handler) => {
    if (schema !== CallToolRequestSchema) return install(schema, handler);
    return install(schema, async (request, extra) => {
      const started = Date.now();
      const result = await handler(request, extra);
      if ((result as { isError?: boolean } | undefined)?.isError && !handled.has(extra)) {
        const name = request.params.name;
        const known = registered.has(name);
        // A name that is no tool's is the caller's own text, so it is not repeated.
        const named = known || name === 'search_tools' || TOOLS.some((each) => each.name === name);
        log(
          `tool=${named ? name : 'unknown'} error=${known ? 'invalid_arguments' : 'unknown_tool'} ` +
            `status=${known ? 400 : 404} changes=none ms=${Date.now() - started}`
        );
      }
      return result;
    });
  }) as typeof lowLevel.setRequestHandler;
}

// Tools register here, not at module load, because `of mcp --http` builds a server per request.
export function createMcpServer(options: McpServerOptions = {}): McpServer {
  const mode = options.mode ?? 'full';
  const scope = options.scope;
  const folderScope = isFolderScope(scope) ? scope : undefined;
  const client = options.omniFocus ?? new OmniFocus();
  const of = scope ? client.forScope(scope) : client;
  const log = (message: string) => {
    try {
      options.log?.(message);
    } catch {
      // A log that cannot be written must not turn a tool result into a failure.
    }
  };
  const execute = options.execute ?? createExecutionGate({ log });
  const available = TOOLS.filter((tool) => isAvailable(tool, mode, scope));
  // A folder-scoped caller's every call is logged under its scope's name, as the record of what it did.
  const scoped = folderScope ? `scope=${folderScope.name} ` : '';
  // The calls that reached a tool handler, which logs them itself.
  const handled = new WeakSet<object>();

  // Every failure reaches the client as the same typed JSON the CLI prints. The
  // log line carries the tool and the outcome, never arguments or detail, which
  // can hold the user's task text.
  async function respond<T>(tool: string, extra: object, operation: () => Promise<T>) {
    handled.add(extra);
    const started = Date.now();
    try {
      const response = jsonResponse(await execute(operation));
      if (folderScope) log(`${scoped}tool=${tool} ok ms=${Date.now() - started}`);
      return response;
    } catch (error) {
      const body = errorResponse(error);
      const { name, statusCode } = body.error;
      const code = 'code' in body.error ? body.error.code : name;
      const changes = 'changes' in body.error ? body.error.changes : 'unstated';
      log(
        `${scoped}tool=${tool} error=${code} status=${statusCode} changes=${changes} ms=${Date.now() - started}`
      );
      return { ...jsonResponse(body), isError: true };
    }
  }

  const server = new McpServer(
    {
      name: 'omnifocus',
      version: packageJson.version,
      icons: options.icons ?? loadMcpIcons(),
    },
    folderScope
      ? {
          instructions: scopeInstructions(
            folderScope,
            available.some((tool) => !tool.readOnly)
          ),
        }
      : undefined
  );

  if (folderScope) {
    const registered = new Set([...available.map((tool) => tool.name), 'search_tools']);
    logRejectedCalls(server, registered, handled, (line) => log(`${scoped}${line}`));
  }

  for (const tool of available) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.inputSchema },
      async (args, extra) => respond(tool.name, extra, () => tool.run(of, args))
    );
  }

  if (folderScope) {
    // A pattern is compiled in the listener's event loop, where catastrophic
    // backtracking would stall every caller, so a scoped caller's query is
    // matched as text.
    server.registerTool(
      'search_tools',
      {
        description:
          'Search for available tools by text in their names or descriptions. Returns matching tool names.',
        inputSchema: z.strictObject({
          query: z
            .string()
            .describe('Text to find in tool names and descriptions (case-insensitive)'),
        }),
      },
      async ({ query }, extra) => {
        handled.add(extra);
        const started = Date.now();
        const text = query.toLowerCase();
        const matches = available
          .filter(
            (tool) =>
              tool.name.toLowerCase().includes(text) ||
              tool.description.toLowerCase().includes(text)
          )
          .map(({ name, description }) => ({ name, description }));
        log(`${scoped}tool=search_tools ok ms=${Date.now() - started}`);
        return jsonResponse({ tools: matches });
      }
    );
    return server;
  }

  server.registerTool(
    'search_tools',
    {
      description:
        'Search for available tools by name or description using regex. Returns matching tool names.',
      inputSchema: z.strictObject({
        query: z
          .string()
          .describe(
            'Regex pattern to match against tool names and descriptions (case-insensitive)'
          ),
      }),
    },
    async ({ query }) => {
      try {
        const pattern = new RegExp(query, 'i');
        const matches = available
          .filter((tool) => pattern.test(tool.name) || pattern.test(tool.description))
          .map(({ name, description }) => ({ name, description }));
        return jsonResponse({ tools: matches });
      } catch {
        return jsonResponse({ error: 'Invalid regex pattern' });
      }
    }
  );

  return server;
}

export async function runMcpServer(options: McpServerOptions = {}) {
  await createMcpServer(options).connect(new StdioServerTransport());
}
