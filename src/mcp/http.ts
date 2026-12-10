import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createExecutionGate } from '../lib/execution-gate.js';
import { createAccessVerifier, type AccessConfig } from './access.js';
import { createMcpServer, type McpServerOptions } from './server.js';
import { loadMcpIcons } from './icons.js';
import { createAuthorizer, type ScopeTable } from './scopes.js';

const LOOPBACK_HOSTNAMES = ['localhost', '127.0.0.1'];
const MAX_IN_FLIGHT_REQUESTS = 16;
const HOST_AUTHORITY = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i;

function normalizeHostname(name: string): string {
  return name.toLowerCase().replace(/\.$/, '');
}

function hostnameOf(hostHeader: string | undefined): string | null {
  const match = hostHeader ? HOST_AUTHORITY.exec(hostHeader) : null;
  return match ? normalizeHostname(match[1]) : null;
}

function sendError(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

async function handleMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: McpServerOptions
): Promise<void> {
  const server = createMcpServer(options);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res);
}

// Listens on loopback only. The Host allowlist blocks DNS rebinding from local browsers;
// add the names a reverse proxy such as `tailscale serve` forwards with `allowedHostnames`.
export interface McpHttpOptions extends Omit<McpServerOptions, 'execute'> {
  access?: AccessConfig;
  /**
   * Gives each caller Access verifies the scope its entry names, and refuses
   * a caller with no entry. Without it, every verified caller has the whole
   * database. `scope`, by contrast, serves every request under one scope.
   */
  scopes?: ScopeTable;
}

export function runMcpHttpServer(
  port: number,
  allowedHostnames: string[] = [],
  options: McpHttpOptions = {}
): Promise<Server> {
  // Either combination would serve some caller more than its scope: a table
  // without Access has no principal to look up, and Access decides each
  // caller's scope, which would replace a pinned one.
  if (options.scopes && !options.access) {
    return Promise.reject(new Error('A scope table requires Cloudflare Access'));
  }
  if (options.scope && (options.access || options.scopes)) {
    return Promise.reject(new Error('A pinned scope cannot be combined with Cloudflare Access'));
  }
  const icons = options.icons ?? loadMcpIcons();
  const verifyAccess = options.access ? createAccessVerifier(options.access) : undefined;
  const authorize = createAuthorizer(options.scopes, options.log);
  const hostnames = new Set([...LOOPBACK_HOSTNAMES, ...allowedHostnames].map(normalizeHostname));
  let inFlight = 0;
  // One gate for the listener: every request shares its capacity and its view of bridge health.
  const execute = createExecutionGate({
    maxConcurrent: MAX_IN_FLIGHT_REQUESTS,
    log: options.log,
  });

  const httpServer = createServer((req, res) => {
    const hostname = hostnameOf(req.headers.host);
    if (!hostname || !hostnames.has(hostname)) {
      sendError(res, 403, `Host not allowed: ${req.headers.host ?? '(missing)'}`);
      return;
    }
    if (req.url?.split('?', 1)[0] !== '/mcp') {
      sendError(res, 404, 'Not found');
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    if (inFlight >= MAX_IN_FLIGHT_REQUESTS) {
      res.setHeader('Retry-After', '1');
      sendError(res, 503, 'Too many concurrent requests');
      return;
    }

    inFlight++;
    res.on('close', () => {
      inFlight--;
    });
    async function dispatch() {
      let scope = options.scope;
      if (verifyAccess) {
        let claims: Awaited<ReturnType<typeof verifyAccess>>;
        try {
          claims = await verifyAccess(req.headers['cf-access-jwt-assertion']);
        } catch {
          sendError(res, 401, 'Invalid or missing Cloudflare Access assertion');
          return;
        }
        // Decided before any MCP message is read.
        const authorization = authorize(claims);
        if (!authorization.allowed) {
          sendError(res, 403, 'This caller has no access to this server');
          return;
        }
        scope = authorization.scope;
      }
      if (!res.destroyed) await handleMcpRequest(req, res, { ...options, icons, execute, scope });
    }
    dispatch().catch((error: unknown) => {
      if (!res.headersSent) {
        sendError(res, 500, error instanceof Error ? error.message : String(error));
      }
    });
  });

  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, '127.0.0.1', () => resolve(httpServer));
  });
}
