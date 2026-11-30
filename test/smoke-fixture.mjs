import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const key = 'test-not-real';
export const file = 'smoke.txt';
export const fileContents = 'metis smoke file contents';

export function json(res, body) {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

export function sse(res, events) {
  res.setHeader('content-type', 'text/event-stream');
  res.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

export async function smoke({ client, tool, respond, verify }) {
  const bin = fileURLToPath(new URL(`../bin/metis-${client}.mjs`, import.meta.url));
  const codex = client === 'codex';
  const generationPath = codex ? '/v1/responses' : '/v1/messages';
  for (const routing of ['off', 'on']) {
    const dir = await mkdtemp(join(tmpdir(), `metis ${client} smoke `));
    const requests = [];
    const evaluations = [];
    let serverError;
    const server = createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
        const path = req.url.split('?')[0];
        if (path === '/evaluate') {
          assert.ok(req.headers.authorization === `Bearer ${key}`, 'expected fixture evaluator authentication');
          evaluations.push(body);
          const candidate = Object.entries(body.questions.tool.criteria).find(([, label]) => label.startsWith(`${tool}:`));
          const choice = value => ({ type: 'choice', choice: value, confidence: 1 });
          return json(res, { answers: { tool: choice(requests.length === 0 && candidate ? candidate[0] : 'passthrough'), effort: choice('low') } });
        }
        if (codex && path === '/v1/models') return json(res, { models: [] });
        if (!codex && path === '/v1/messages/count_tokens') return json(res, { input_tokens: 20 });
        assert.ok(path === generationPath, `expected a request to ${generationPath}`);
        assert.ok(codex ? req.headers.authorization === `Bearer ${key}` : req.headers['x-api-key'] === key, 'expected fixture model authentication');
        assert.ok(!req.headers['x-metis-token'] && !req.headers['x-metis-task-id'], 'Metis headers leaked upstream');
        requests.push(body);
        respond(res, body, requests.length - 1, dir);
      } catch (error) {
        serverError ??= error;
        res.statusCode = 400;
        res.end('{}');
      }
    });
    let env;
    try {
      const upstream = `http://127.0.0.1:${await listen(server)}`;
      const picker = createServer();
      const port = await listen(picker);
      await new Promise(resolve => picker.close(resolve));
      const state = join(dir, 'state');
      env = {
        PATH: process.env.PATH, HOME: dir, CODEX_HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'claude'),
        METIS_CONFIG: join(dir, 'metis.json'), METIS_STATE_DIR: state, METIS_PORT: String(port), METIS_ROUTING: routing,
        UPSTREAM_BASE_URL: `${upstream}/v1`, OPENAI_BASE_URL: `${upstream}/v1`,
        METIS_ANTHROPIC_BASE_URL: upstream, ANTHROPIC_BASE_URL: upstream, ANTHROPIC_API_KEY: key,
        OPENROUTER_API_KEY: key, METIS_URL: `${upstream}/evaluate`,
        METIS_CODEX_BIN: process.env.METIS_CODEX_BIN ?? 'codex', METIS_CLAUDE_BIN: process.env.METIS_CLAUDE_BIN ?? 'claude',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
      };
      if (process.platform === 'win32') Object.assign(env, {
        SystemRoot: process.env.SystemRoot, COMSPEC: process.env.COMSPEC, PATHEXT: process.env.PATHEXT,
        USERPROFILE: dir, LOCALAPPDATA: dir, APPDATA: dir, TEMP: dir, TMP: dir,
      });
      if (codex) {
        await writeFile(join(dir, 'config.toml'), `openai_base_url = "${upstream}/v1"\nchatgpt_base_url = "${upstream}"\n`);
        await writeFile(join(dir, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: key }), { mode: 0o600 });
      }
      await writeFile(join(dir, file), fileContents);
      const launch = async (...args) => {
        const pending = exec(process.execPath, [bin, '--', ...args], { env, cwd: dir, timeout: 30_000 });
        pending.child.stdin.end();
        const result = await pending.catch(error => {
          const detail = (error.stderr || error.stdout || '').slice(-1500).replace(/\b[a-f0-9]{64}\b/gi, '[redacted]');
          throw serverError ?? Error(`${client} fixture launch failed (${error.code ?? error.signal})\n${detail}`);
        });
        assert.ifError(serverError);
        assert.ok(!(await readdir(state)).some(name => name.startsWith('claude-')), 'Claude temporary settings remain after exit');
        return result.stdout;
      };
      const metrics = async () => {
        const { token } = JSON.parse(await readFile(join(state, 'instance.json'), 'utf8'));
        const res = await fetch(`http://127.0.0.1:${port}/control/metrics`, { headers: { 'x-metis-token': token }, signal: AbortSignal.timeout(2000) });
        assert.equal(res.status, 200);
        return res.json();
      };
      await verify({ launch, requests, evaluations, routing, metrics });
    } finally {
      try {
        if (env) await exec(process.execPath, [bin, '--stop'], { env, cwd: dir, timeout: 10_000 });
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(dir, { recursive: true, force: true });
      }
    }
    console.log(`${client} routing ${routing}: tool result, compaction, continuation and session resume verified.`);
  }
}
