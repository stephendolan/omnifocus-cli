import { readFileSync, statSync } from 'node:fs';

/**
 * How the probe reaches an MCP endpoint: one JSON-RPC message per HTTP POST,
 * the way every listener serves it. The fake database, a temporary listener,
 * and the public endpoint differ only in the URL and the headers.
 */
export interface Endpoint {
  readonly label: string;
  post(body: unknown): Promise<{ status: number; body: unknown }>;
}

/** Ends a run: the endpoint stopped answering, or an answer says the bridge is unwell. */
export class ProbeStop extends Error {}

/**
 * An endpoint over HTTP. A redirect is returned, not followed, because
 * Cloudflare answers an unadmitted request with one. Errors name the endpoint
 * by its label only, since the headers may hold a secret.
 */
export function httpEndpoint(
  label: string,
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 60_000
): Endpoint {
  return {
    label,
    async post(body) {
      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...headers,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new ProbeStop(`${label}: no answer within ${timeoutMs} ms`);
      }
      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
      return { status: response.status, body: parsed };
    },
  };
}

/**
 * Reads a service token from a dotenv file the owner wrote. The file must be
 * readable by its owner only, and its values never leave this function except
 * as request headers.
 */
export function serviceTokenHeaders(path: string): Record<string, string> {
  if ((statSync(path).mode & 0o077) !== 0) {
    throw new ProbeStop(`Credential file ${path} must be readable by its owner only (mode 600)`);
  }
  const values = new Map<string, string>();
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim();
    const equals = trimmed.indexOf('=');
    if (!trimmed || trimmed.startsWith('#') || equals === -1) continue;
    values.set(trimmed.slice(0, equals), trimmed.slice(equals + 1).replace(/^(['"])(.*)\1$/, '$2'));
  }
  const id = values.get('CF_ACCESS_CLIENT_ID');
  const secret = values.get('CF_ACCESS_CLIENT_SECRET');
  if (!id || !secret) {
    throw new ProbeStop(
      `Credential file ${path} needs CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET`
    );
  }
  return { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret };
}

export interface Answer {
  ok: boolean;
  /** The tool's text, or the JSON-RPC error message. */
  text: string;
}

export interface ToolInfo {
  name: string;
  description?: string;
  inputSchema: { properties?: Record<string, unknown>; required?: string[] };
}

let sequence = 0;

/** Sends one JSON-RPC request. Anything but HTTP 200 ends the run. */
export async function rpc(
  endpoint: Endpoint,
  method: string,
  params?: unknown
): Promise<{ result?: Record<string, unknown>; error?: { code: number; message: string } }> {
  const { status, body } = await endpoint.post({ jsonrpc: '2.0', id: ++sequence, method, params });
  if (status !== 200 || typeof body !== 'object' || body === null) {
    throw new ProbeStop(`${endpoint.label}: HTTP ${status} for ${method}`);
  }
  return body as { result?: Record<string, unknown>; error?: { code: number; message: string } };
}

// Codes that mean OmniFocus or the bridge is not answering normally. The run
// stops at the first one, as the operations guide requires after a timeout.
const UNWELL = new Set([
  'timeout',
  'unresponsive',
  'busy',
  'expired',
  'bridge_error',
  'script_error',
]);

export function errorOf(answer: Answer): Record<string, unknown> | undefined {
  if (answer.ok) return undefined;
  try {
    const error = (JSON.parse(answer.text) as { error?: Record<string, unknown> }).error;
    return error && typeof error === 'object' ? error : undefined;
  } catch {
    return undefined;
  }
}

export async function callTool(
  endpoint: Endpoint,
  name: string,
  args: Record<string, unknown> = {}
): Promise<Answer> {
  const body = await rpc(endpoint, 'tools/call', { name, arguments: args });
  if (body.error) return { ok: false, text: body.error.message };
  const content = (body.result?.content ?? []) as Array<{ text?: string }>;
  const answer = { ok: body.result?.isError !== true, text: content[0]?.text ?? '' };
  const code = errorOf(answer)?.code;
  if (typeof code === 'string' && UNWELL.has(code)) {
    throw new ProbeStop(`${endpoint.label}: ${name} answered ${code}; stopping`);
  }
  return answer;
}

export async function listTools(endpoint: Endpoint): Promise<ToolInfo[]> {
  const body = await rpc(endpoint, 'tools/list');
  if (!body.result) throw new ProbeStop(`${endpoint.label}: tools/list failed`);
  return body.result.tools as ToolInfo[];
}
