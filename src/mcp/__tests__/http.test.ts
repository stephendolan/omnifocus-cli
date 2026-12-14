import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fakeOmniFocus } from '../../lib/__tests__/fixtures/fake-omnifocus.js';
import { runMcpHttpServer } from '../http.js';

const MCP_HEADERS = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
};

const rpc = (id: number, method: string, params: object = {}) => ({
  jsonrpc: '2.0',
  id,
  method,
  params,
});

function send(
  port: number,
  method: string,
  path: string,
  body?: unknown,
  host = `127.0.0.1:${port}`
) {
  return new Promise<{ status: number; body: string; timing?: string }>((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method, path, headers: { ...MCP_HEADERS, Host: host } },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          data += chunk;
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: data,
            timing: res.headers['server-timing']?.toString(),
          })
        );
      }
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

// Sends headers for a body that never arrives, holding the request open.
function stall(port: number) {
  const req = request({
    host: '127.0.0.1',
    port,
    method: 'POST',
    path: '/mcp',
    headers: { ...MCP_HEADERS, Host: `127.0.0.1:${port}`, 'Content-Length': '100' },
  });
  req.on('error', () => {});
  req.flushHeaders();
  return req;
}

describe('HTTP server timing', () => {
  it('reports only request totals when a batch mixes a successful read and a bridge failure', async () => {
    const { of, execute } = fakeOmniFocus();
    execute.mockResolvedValueOnce(JSON.stringify({ ok: true, value: 3, omniMs: 1 }));
    execute.mockResolvedValueOnce('invalid bridge response');
    const server = await runMcpHttpServer(0, [], { omniFocus: of });
    try {
      const port = (server.address() as AddressInfo).port;
      const count = (id: number) =>
        rpc(id, 'tools/call', { name: 'get_inbox_count', arguments: {} });
      const response = await send(port, 'POST', '/mcp', [count(1), count(2)]);
      const replies = JSON.parse(response.body);
      expect(replies).toHaveLength(2);
      const values = replies.map(({ result }: { result: { content: { text: string }[] } }) =>
        JSON.parse(result.content[0].text)
      );
      expect(values).toContainEqual({ count: 3 });
      expect(values).toContainEqual({ error: expect.objectContaining({ code: 'bridge_error' }) });
      expect(response.timing).toMatch(/^access;dur=0\.00, total;dur=[\d.]+$/);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('separates concurrent tool and control requests and preserves partial write errors', async () => {
    const { of, Task } = fakeOmniFocus();
    const task = new Task('Private task');
    Object.assign(task, { markComplete: () => {} });
    const server = await runMcpHttpServer(0, [], { omniFocus: of });
    try {
      const port = (server.address() as AddressInfo).port;
      const call = (id: number, name: string, args: object) =>
        send(port, 'POST', '/mcp', rpc(id, 'tools/call', { name, arguments: args }));
      const idOrName = task.id.primaryKey;
      const [read, control] = await Promise.all([
        call(1, 'get_task', { idOrName }),
        call(2, 'search_tools', { query: 'get_task' }),
      ]);
      expect(JSON.parse(read.body).result.isError).not.toBe(true);
      expect(control.timing).toMatch(/^access;dur=0.00, mcp;dur=[\d.]+, total;dur=[\d.]+$/);
      const failed = await call(3, 'update_task', { idOrName, flagged: true, completed: true });
      const result = JSON.parse(failed.body).result;
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0].text).error).toMatchObject({
        code: 'partial_write',
        changes: 'partial',
      });
      expect(task.flagged).toBe(true);
      for (const response of [read, failed]) {
        expect(response.timing).toMatch(
          /^access;dur=0.00, mcp;dur=[\d.]+, bridge;dur=[\d.]+, omni;dur=[\d.]+, total;dur=[\d.]+$/
        );
        expect(response.body).not.toContain('omniMs');
      }
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe('MCP icon override', () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );

  it('loads the environment override once at listener startup and preserves its PNG bytes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'of-icon-'));
    const iconPath = join(dir, 'custom.png');
    const previous = process.env.OMNIFOCUS_MCP_ICON_PNG;
    let server: Server | undefined;
    try {
      writeFileSync(iconPath, png);
      process.env.OMNIFOCUS_MCP_ICON_PNG = iconPath;
      server = await runMcpHttpServer(0);
      delete process.env.OMNIFOCUS_MCP_ICON_PNG;
      unlinkSync(iconPath);
      const port = (server.address() as AddressInfo).port;
      for (const id of [1, 2]) {
        const res = await send(
          port,
          'POST',
          '/mcp',
          rpc(id, 'initialize', {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'test', version: '1' },
          })
        );
        expect(res.status).toBe(200);
        const icons = JSON.parse(res.body).result.serverInfo.icons;
        expect(icons).toEqual([
          {
            src: `data:image/png;base64,${png.toString('base64')}`,
            mimeType: 'image/png',
            sizes: ['1x1'],
          },
        ]);
      }
    } finally {
      if (previous === undefined) delete process.env.OMNIFOCUS_MCP_ICON_PNG;
      else process.env.OMNIFOCUS_MCP_ICON_PNG = previous;
      server?.closeAllConnections();
      server?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects an unreadable configured icon before starting the listener', () => {
    const dir = mkdtempSync(join(tmpdir(), 'of-icon-'));
    const previous = process.env.OMNIFOCUS_MCP_ICON_PNG;
    try {
      process.env.OMNIFOCUS_MCP_ICON_PNG = join(dir, 'missing.png');
      expect(() => runMcpHttpServer(0)).toThrow('ENOENT');
    } finally {
      if (previous === undefined) delete process.env.OMNIFOCUS_MCP_ICON_PNG;
      else process.env.OMNIFOCUS_MCP_ICON_PNG = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects invalid PNG headers and zero dimensions before starting the listener', () => {
    const dir = mkdtempSync(join(tmpdir(), 'of-icon-'));
    const iconPath = join(dir, 'invalid.png');
    const previous = process.env.OMNIFOCUS_MCP_ICON_PNG;
    try {
      process.env.OMNIFOCUS_MCP_ICON_PNG = iconPath;
      const zeroWidth = Buffer.from(png);
      zeroWidth.writeUInt32BE(0, 16);
      for (const data of [Buffer.from('not a PNG'), zeroWidth]) {
        writeFileSync(iconPath, data);
        expect(() => runMcpHttpServer(0)).toThrow('OMNIFOCUS_MCP_ICON_PNG');
      }
    } finally {
      if (previous === undefined) delete process.env.OMNIFOCUS_MCP_ICON_PNG;
      else process.env.OMNIFOCUS_MCP_ICON_PNG = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('runMcpHttpServer', () => {
  let server: Server;
  let port: number;

  beforeAll(async () => {
    server = await runMcpHttpServer(0, ['Mac.Example.ts.net.']);
    port = (server.address() as AddressInfo).port;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('includes self-contained icons in the HTTP initialize result', async () => {
    const res = await send(
      port,
      'POST',
      '/mcp',
      rpc(0, 'initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      })
    );
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).result.serverInfo).toMatchObject({
      name: 'omnifocus',
      icons: [128, 64].map((size) => ({
        src: expect.stringMatching(/^data:image\/png;base64,/),
        mimeType: 'image/png',
        sizes: [`${size}x${size}`],
      })),
    });
  });

  it('lists tools over Streamable HTTP', async () => {
    const res = await send(port, 'POST', '/mcp', rpc(1, 'tools/list'));
    expect(res.status).toBe(200);
    const names = JSON.parse(res.body).result.tools.map((tool: { name: string }) => tool.name);
    expect(names).toContain('list_tasks');
  });

  it('calls tools', async () => {
    const res = await send(
      port,
      'POST',
      '/mcp',
      rpc(2, 'tools/call', { name: 'search_tools', arguments: { query: 'inbox' } })
    );
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).result.content[0].text).toContain('list_inbox');
  });

  it('accepts allowed hostnames on any port, normalized', async () => {
    for (const host of ['mac.example.ts.net:8443', 'MAC.EXAMPLE.TS.NET.:8443', 'LOCALHOST.']) {
      expect((await send(port, 'POST', '/mcp', rpc(3, 'tools/list'), host)).status).toBe(200);
    }
  });

  it('rejects other Host values', async () => {
    for (const host of ['attacker.example', 'evil@localhost', 'localhost/evil']) {
      expect((await send(port, 'POST', '/mcp', rpc(4, 'tools/list'), host)).status).toBe(403);
    }
  });

  it('serves only POST /mcp', async () => {
    expect((await send(port, 'GET', '/mcp')).status).toBe(405);
    expect((await send(port, 'POST', '/other', rpc(5, 'tools/list'))).status).toBe(404);
  });

  it('keeps serving after a malformed request target', async () => {
    expect((await send(port, 'POST', '//[', rpc(6, 'tools/list'))).status).toBe(404);
    expect((await send(port, 'POST', '/mcp', rpc(7, 'tools/list'))).status).toBe(200);
  });
});

// Bun's HTTP server never reports a client that disconnects mid-request, so the
// in-flight cap runs against the built CLI under Node, the runtime it ships with.
describe('of mcp --http under Node', () => {
  const distCli = join(process.cwd(), 'dist', 'cli.js');

  it('caps in-flight requests and frees capacity when clients disconnect', async () => {
    if (!existsSync(distCli)) {
      throw new Error('dist/cli.js not found — run `bun run build` before this test suite.');
    }
    const child = spawn(distCli, ['mcp', '--http', '0'], { stdio: ['ignore', 'ignore', 'pipe'] });
    try {
      const port = await new Promise<number>((resolve, reject) => {
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk: string) => {
          const match = /127\.0\.0\.1:(\d+)/.exec(chunk);
          if (match) resolve(Number(match[1]));
        });
        child.on('exit', (code) => reject(new Error(`server exited with code ${code}`)));
      });

      const stalled = Array.from({ length: 16 }, () => stall(port));
      await Bun.sleep(200);
      expect((await send(port, 'POST', '/mcp', rpc(8, 'tools/list'))).status).toBe(503);

      for (const req of stalled) req.destroy();
      let status = 0;
      for (let attempt = 0; attempt < 20 && status !== 200; attempt++) {
        await Bun.sleep(50);
        status = (await send(port, 'POST', '/mcp', rpc(9, 'tools/list'))).status;
      }
      expect(status).toBe(200);
    } finally {
      child.kill();
    }
  });
});

describe('execution capacity after disconnect under Node', () => {
  it('holds slots until the OmniFocus operations settle', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'of-execution-'));
    const build = await Bun.build({
      entrypoints: [join(import.meta.dir, 'fixtures/execution-server.ts')],
      outdir: dir,
      target: 'node',
    });
    if (!build.success) throw new Error(build.logs.join('\n'));
    const child = spawn('node', [join(dir, 'execution-server.js')], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    const requests: ReturnType<typeof request>[] = [];
    try {
      const [{ port }] = await once(child, 'message');
      const started = new Promise<void>((resolve) =>
        child.on('message', (message: { started?: number }) => {
          if (message.started === 16) resolve();
        })
      );
      for (let i = 0; i < 16; i++) {
        const req = request({
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/mcp',
          headers: MCP_HEADERS,
        });
        req.on('error', () => {});
        req.end(JSON.stringify(rpc(i, 'tools/call', { name: 'list_perspectives', arguments: {} })));
        requests.push(req);
      }
      await started;
      for (const req of requests) req.destroy();
      let available = false;
      for (let attempt = 0; attempt < 40 && !available; attempt++) {
        await Bun.sleep(25);
        available = (await send(port, 'POST', '/mcp', rpc(20, 'tools/list'))).status === 200;
      }
      expect(available).toBe(true);
      const blocked = await send(
        port,
        'POST',
        '/mcp',
        rpc(21, 'tools/call', { name: 'list_perspectives', arguments: {} })
      );
      const result = JSON.parse(blocked.body).result;
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0].text)).toEqual({
        error: {
          name: 'omnifocus_error',
          detail: 'Too many concurrent OmniFocus operations',
          statusCode: 503,
          code: 'busy',
          changes: 'none',
        },
      });
      child.send('release');
      await once(child, 'message');
      const next = send(
        port,
        'POST',
        '/mcp',
        rpc(23, 'tools/call', { name: 'list_perspectives', arguments: {} })
      );
      await once(child, 'message');
      child.send('release');
      expect(JSON.parse((await next).body).result.content).toEqual([
        { type: 'text', text: JSON.stringify([{ id: 'Inbox', name: 'Inbox' }], null, 2) },
      ]);
    } finally {
      for (const req of requests) req.destroy();
      child.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
