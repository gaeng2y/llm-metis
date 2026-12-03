import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, stat, rename, unlink, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { loadConfig, normalizedEnv, PROVIDERS } from './config.js';
import { createGateway } from './gateway.js';
import { object } from './decision.js';
import { cohort } from './metrics.js';
import { codexLaunch, claudeLaunch, dashboardLaunch, writePrivateFile } from './platform.js';
import { configure, configuredEnv, configPath } from './configure.js';

interface Instance { id: string; token: string; port: number; pid: number; legacy?: boolean }
const STARTUP_TIMEOUT_MS = 8000;
const stateDir = () => resolve(process.env.METIS_STATE_DIR ?? join(homedir(), '.local', 'state', 'llm-metis'));
const stateFile = () => join(stateDir(), 'instance.json');
const origin = (i: Instance) => `http://127.0.0.1:${i.port}`;
async function readInstance(file = stateFile()): Promise<Instance | undefined> {
  try {
    const v: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (object(v) && typeof v.id === 'string' && typeof v.token === 'string' && /^[a-f0-9]{64}$/.test(v.token) && Number.isInteger(v.port) && Number(v.port) > 0 && Number(v.port) <= 65535 && Number.isInteger(v.pid)) return v as unknown as Instance;
  } catch { /* Missing/stale state is handled by the requested command. */ }
}
async function api(i: Instance, path: string, body?: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const timeout = AbortSignal.timeout(2000);
  const res = await fetch(`${origin(i)}/control/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { [i.legacy ? 'x-jev-token' : 'x-metis-token']: i.token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: 'error' });
  if (!res.ok) throw Error('Gateway management request failed');
  return await res.json() as Record<string, unknown>;
}
async function running(currentOnly = false, signal?: AbortSignal) {
  const files = [stateFile()];
  if (process.env.METIS_STATE_DIR === undefined) files.push(join(homedir(), '.local', 'state', 'jev-control', 'instance.json'));
  for (const file of files) {
    const saved = await readInstance(file);
    if (!saved || (file !== stateFile() && saved.port !== Number(process.env.METIS_PORT ?? 8791))) continue;
    for (const legacy of [false, true]) {
      if (signal?.aborted) return;
      const instance = { ...saved, legacy };
      let status: Record<string, unknown>;
      try { status = await api(instance, 'status', undefined, signal); }
      catch { continue; } // Never signal a PID from a stale file.
      if (status.service !== (legacy ? 'jev-control' : 'llm-metis') || status.pid !== instance.pid) continue;
      if (currentOnly && legacy) throw Error('An older gateway is running. After its tasks finish, run metis-codex --stop then metis-codex --start to use Metis.');
      return { instance, status };
    }
  }
}
export async function detectUpstream(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  if (env.UPSTREAM_BASE_URL) return env.UPSTREAM_BASE_URL;
  try {
    const auth = JSON.parse(await readFile(join(env.CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json'), 'utf8'));
    if (auth.auth_mode === 'chatgpt' || (auth.tokens && !auth.OPENAI_API_KEY)) return 'https://chatgpt.com/backend-api/codex';
  } catch { /* Keyring-only logins need an explicit UPSTREAM_BASE_URL. */ }
  return 'https://api.openai.com/v1';
}
export function codexArgs(url: string): string[] {
  const settings = {
    model_provider: '"metis"',
    'model_providers.metis.name': '"Metis"',
    'model_providers.metis.base_url': JSON.stringify(`${url}/v1`),
    'model_providers.metis.wire_api': '"responses"',
    'model_providers.metis.requires_openai_auth': 'true',
    'model_providers.metis.supports_websockets': 'false',
    'model_providers.metis.env_http_headers': '{ "x-metis-token" = "METIS_CONTROL_TOKEN", "x-metis-task-id" = "METIS_CONTROL_TASK_ID" }',
  };
  return Object.entries(settings).flatMap(([key, value]) => ['-c', `${key}=${value}`]);
}
async function serve() {
  const env = await configuredEnv();
  const config = loadConfig({ ...env, UPSTREAM_BASE_URL: await detectUpstream(env) });
  await mkdir(stateDir(), { recursive: true, mode: 0o700 });
  const instance: Instance = { id: randomUUID(), token: randomBytes(32).toString('hex'), port: config.port, pid: process.pid };
  let stopping = false;
  const stop = () => {
    if (stopping) return; stopping = true;
    const forced = setTimeout(() => server.closeAllConnections(), 5000); forced.unref();
    server.close(() => { void (async () => {
      clearTimeout(forced);
      if ((await readInstance())?.id === instance.id) await unlink(stateFile()).catch(() => {});
    })().finally(() => { process.exitCode = 0; }); });
  };
  const { server } = createGateway({ config, token: instance.token, onStop: stop });
  server.listen(config.port, '127.0.0.1');
  await once(server, 'listening');
  try {
    const tmp = `${stateFile()}.${instance.id}`;
    await writePrivateFile(tmp, JSON.stringify(instance));
    await rename(tmp, stateFile());
  } catch { server.close(); throw Error('Cannot write private gateway state'); }
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
  if (process.send) { process.send({ ready: true }); process.disconnect(); }
}
async function ensureStarted() {
  const existing = await running(true); if (existing) return existing;
  await mkdir(stateDir(), { recursive: true, mode: 0o700 });
  const lock = join(stateDir(), 'start.lock');
  const deadline = AbortSignal.timeout(STARTUP_TIMEOUT_MS);
  for (;;) {
    try { await mkdir(lock, { mode: 0o700 }); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const live = await running(true, deadline);
    if (live) return live;
    try { await delay(100, undefined, { signal: deadline }); }
    catch { throw Error(`Timed out waiting for another gateway start. If no start process remains, remove ${lock} and retry.`); }
  }
  try {
    const again = await running(true); if (again) return again;
    const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/metis-codex.mjs', import.meta.url)), '--serve'], { detached: true, windowsHide: true, stdio: ['ignore','ignore','ignore','ipc'], env: process.env });
    await new Promise<void>((accept, reject) => {
      const timer = setTimeout(() => { child.kill('SIGTERM'); reject(Error('Gateway startup timed out')); }, STARTUP_TIMEOUT_MS);
      const cleanup = () => { clearTimeout(timer); child.removeAllListeners('error'); child.removeAllListeners('exit'); child.removeAllListeners('message'); };
      child.once('error', () => { cleanup(); reject(Error('Cannot launch gateway')); });
      child.once('exit', () => { cleanup(); reject(Error('Gateway startup failed; run metis-codex --serve for details')); });
      child.once('message', msg => { cleanup(); if (object(msg) && msg.ready === true) accept(); else reject(Error('Gateway startup failed; run metis-codex --serve for details')); });
    });
    child.unref();
    const started = await running();
    if (!started) throw Error('Gateway did not become ready');
    return started;
  } finally { await rmdir(lock); }
}
const help = `metis-codex [-- <codex arguments>]
  configure               Select provider and save an API key (hidden input)
  configuration           Alias for configure
  config-path             Show the user configuration file path
  --start                 Start local background gateway
  --stop                  Gracefully stop this gateway
  --status                Show configuration and observed evaluation/routing (no probe)
  --routing on|off        Enable/disable both decisions
  --tool-routing on|off   Toggle tool decisions
  --effort-routing on|off Toggle effort decisions
  --dashboard             Open private local dashboard
  --serve                 Run in foreground (diagnostics)

Uses current Codex authentication and per-process configuration overrides.
Run metis-codex configure once; settings work from any project directory.
Nonempty METIS_PROVIDER and API keys in the environment/local .env override saved settings.
METIS_STATE_DIR and METIS_PORT select an independent local instance.
No arguments launches Codex; the gateway remains running until --stop.`;

async function claudeRootLocalSettings(): Promise<string | undefined> {
  if (process.platform === 'win32' || !process.getuid) return;
  const uid = process.getuid();
  const home = await realpath(homedir()).catch(() => resolve(homedir()));
  const ownedCheckout = async (root: string) => {
    if (root === home) return false;
    for (const path of [root, join(root, '.git'), join(root, '.claude')]) {
      try {
        const entry = await lstat(path);
        if (entry.uid !== uid || (entry.isSymbolicLink() && (await stat(path)).uid !== uid)) return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' && path === join(root, '.claude')) continue;
        return false;
      }
    }
    return true;
  };
  // Resolve the launch directory even when invoked from a Git hook with its own GIT_DIR.
  const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = (args: string[]) => promisify(execFile)('git', args, { env: { ...gitEnv, LC_ALL: 'C' }, timeout: 5000 });
  try {
    const result = await git(['rev-parse', '--show-toplevel']);
    let root = result.stdout.replace(/\n$/, '');
    if (!await ownedCheckout(root)) return;
    if ((await stat(join(root, '.git'))).isFile()) {
      const { stdout } = await git(['worktree', 'list', '--porcelain', '-z']);
      const [primary, ...linked] = stdout.split('\0\0');
      // A separate git directory also uses a .git file, but its checkout is not a linked worktree.
      if (linked.some(record => record.startsWith(`worktree ${root}\0`))) {
        const [path, kind] = primary!.split('\0', 2);
        if (!path?.startsWith('worktree ') || kind === 'bare') return;
        root = path.slice('worktree '.length);
        if (!await ownedCheckout(root)) return;
      }
    }
    if (root !== process.cwd()) return join(root, '.claude', 'settings.local.json');
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === 'ENOENT' || /not a git repository|dubious ownership|must be run in a work tree/.test(failure.stderr ?? '')) return;
    throw Error('Cannot resolve Claude local settings from the Git checkout.');
  }
}

async function claudeArguments(args: string[], env: NodeJS.ProcessEnv, file: string, baseUrl: string, token: string, taskId: string) {
  const forwarded: string[] = [];
  let settings: Record<string, unknown> = {};
  let sources = ['user','project','local'];
  for (let n = 0; n < args.length; n++) {
    const arg = args[n]!;
    if (arg === '--') { forwarded.push(...args.slice(n)); break; }
    if (arg === '--setting-sources' || arg.startsWith('--setting-sources=')) {
      const value = arg === '--setting-sources' ? args[++n] : arg.slice('--setting-sources='.length);
      if (value === undefined) throw Error('Claude --setting-sources requires a value.');
      sources = value.split(',');
      forwarded.push('--setting-sources', value);
    } else if (arg === '--settings' || arg.startsWith('--settings=')) {
      const value = arg === '--settings' ? args[++n] : arg.slice('--settings='.length);
      try {
        if (!value) throw Error();
        const parsed: unknown = JSON.parse(value.trimStart().startsWith('{') ? value : await readFile(resolve(value), 'utf8'));
        if (!object(parsed) || (parsed.env !== undefined && !object(parsed.env))) throw Error();
        settings = parsed;
      } catch { throw Error('Claude --settings must be a readable JSON settings file or a JSON object.'); }
    } else forwarded.push(arg);
  }
  const settingEnv = object(settings.env) ? settings.env : {};
  let effective: Record<string, unknown> = { ...env };
  const files = [
    ['user', join(env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'settings.json')],
    ['project', resolve('.claude/settings.json')],
    ['local', resolve('.claude/settings.local.json')],
  ];
  if (sources.includes('local')) {
    const rootLocal = await claudeRootLocalSettings();
    if (rootLocal) files.push(['local', rootLocal]);
  }
  for (const [source, path] of files) if (sources.includes(source!)) {
    try {
      const saved: unknown = JSON.parse(await readFile(path!, 'utf8'));
      if (object(saved) && object(saved.env)) effective = { ...effective, ...saved.env };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw Error(`Cannot read Claude ${source} settings.`);
    }
  }
  effective = { ...effective, ...settingEnv };
  if (process.platform === 'win32') effective = Object.fromEntries(Object.entries(effective).map(([key, value]) => [key.toUpperCase(), value]));
  const providers = ['CLAUDE_CODE_USE_BEDROCK','CLAUDE_CODE_USE_VERTEX','CLAUDE_CODE_USE_FOUNDRY'];
  if (providers.some(key => ['1','true','yes','on'].includes(String(effective[key]).trim().toLowerCase()))) throw Error('metis-claude uses the Anthropic Messages API. Bedrock, Vertex, and Foundry modes require the original claude command.');
  // Keep authorization tied to the loopback URL, so a managed URL override cannot leak a private header.
  const privateUrl = `${baseUrl}/${token}/${taskId}`;
  await writePrivateFile(file, JSON.stringify({ ...settings, env: { ...settingEnv,
    ...Object.fromEntries(providers.map(key => [key, '0'])),
    ANTHROPIC_BASE_URL: privateUrl,
  } }));
  env.ANTHROPIC_BASE_URL = privateUrl;
  delete env.METIS_CONTROL_TOKEN;
  delete env.METIS_CONTROL_TASK_ID;
  const at = forwarded.indexOf('--');
  forwarded.splice(at < 0 ? forwarded.length : at, 0, '--settings', file);
  return forwarded;
}

export async function main(args = process.argv.slice(2), client: 'codex' | 'claude' = 'codex') {
  Object.assign(process.env, normalizedEnv());
  const name = client === 'claude' ? 'Claude Code' : 'Codex';
  const commandName = `metis-${client}`;
  if (args[0] === '--help' || args[0] === '-h') { console.log(client === 'codex' ? help : help.replaceAll('metis-codex', commandName).replaceAll('Codex', name).replace('<codex arguments>', '<claude arguments>')); return; }
  if (args[0] === 'configure' || args[0] === 'configuration') {
    if (await configure(args.slice(1))) {
      if (await running()) console.log('A gateway is already running. After its tasks finish, apply settings with metis-codex --stop then metis-codex --start. Restarting clears dashboard metrics.');
      else console.log(`Run ${commandName} from your project directory to start ${name}.`);
    }
    return;
  }
  if (args[0] === 'config-path') {
    if (args.length !== 1) throw Error(`Usage: ${commandName} config-path`);
    console.log(configPath()); return;
  }
  if (args[0] === '--serve') { await serve(); return; }
  if (args[0] === '--status') {
    const live = await running();
    console.log(live ? JSON.stringify(live.status, null, 2) : 'llm-metis is stopped'); return;
  }
  if (args[0] === '--stop') {
    const live = await running();
    if (!live) { console.log('llm-metis is stopped'); return; }
    await api(live.instance, 'stop', {});
    for (let n = 0; n < 70; n++) {
      const status = await api(live.instance, 'status').catch(() => undefined);
      if (!status || status.pid !== live.instance.pid || status.service !== live.status.service) { console.log('llm-metis stopped'); return; }
      await delay(100);
    }
    throw Error('Gateway is still stopping');
  }
  const command = args[0];
  const management = ['--routing','--tool-routing','--effort-routing'];
  if (command && management.includes(command) && (args.length !== 2 || !['on','off'].includes(args[1]!))) throw Error(`${command} requires on or off`);
  const { instance, status } = await ensureStarted();
  if (command === '--start') { console.log(`llm-metis running at ${origin(instance)}`); return; }
  if (command && management.includes(command)) {
    const enabled = args[1] === 'on';
    const patch = command === '--routing' ? { toolRouting: enabled, effortRouting: enabled } : command === '--tool-routing' ? { toolRouting: enabled } : { effortRouting: enabled };
    console.log(JSON.stringify(await api(instance, 'routing', patch))); return;
  }
  if (command === '--dashboard') {
    const url = `${origin(instance)}/dashboard#token=${instance.token}`;
    const opener = dashboardLaunch(url);
    try {
      const child = spawn(opener.file, opener.args, { stdio: 'ignore', windowsHide: true });
      const [code] = await once(child, 'exit');
      if (code !== 0) throw Error('Browser launch failed');
    } catch { throw Error('Could not open the local dashboard. A desktop browser is required; Linux also needs xdg-open.'); }
    console.log(`Dashboard opened at ${origin(instance)}/dashboard`); return;
  }
  const taskId = randomUUID();
  const launchCohort = cohort({ toolRouting: Boolean(status.toolRouting), effortRouting: Boolean(status.effortRouting) });
  const started = performance.now();
  const childEnv: NodeJS.ProcessEnv = { ...process.env, METIS_CONTROL_TOKEN: instance.token, METIS_CONTROL_TASK_ID: taskId };
  for (const name of Object.keys(childEnv)) {
    if (Object.values(PROVIDERS).some(({ key }) => key === (process.platform === 'win32' ? name.toUpperCase() : name))) delete childEnv[name];
  }
  const userArgs = command === '--' ? args.slice(1) : args;
  let settingsFile: string | undefined;
  let child: ChildProcess | undefined;
  // The foreground client handles terminal Ctrl-C itself.
  const interrupt = () => {}; const terminate = () => { child?.kill('SIGTERM'); };
  try {
    let launch;
    if (client === 'claude') {
      if (!Array.isArray(status.protocols) || !status.protocols.includes('messages')) throw Error('This gateway needs an update. After active tasks finish, run metis-codex --stop, then metis-claude.');
      settingsFile = join(stateDir(), `claude-${taskId}.json`);
      const forwarded = await claudeArguments(userArgs, childEnv, settingsFile, `${origin(instance)}/anthropic`, instance.token, taskId);
      launch = claudeLaunch(process.env.METIS_CLAUDE_BIN ?? 'claude', forwarded, childEnv);
    } else {
      // Codex exec owns its -c parser; put overrides inside the active command's options.
      const delimiter = userArgs.indexOf('--');
      const at = delimiter < 0 ? userArgs.length : delimiter;
      launch = codexLaunch(process.env.METIS_CODEX_BIN ?? 'codex', [...userArgs.slice(0, at), ...codexArgs(origin(instance)), ...userArgs.slice(at)], childEnv);
    }
    if (status.accountingVersion === 1) await api(instance, 'task/start', { id: taskId, cohort: launchCohort }).catch(() => {});
    child = spawn(launch.file, launch.args, { stdio: 'inherit', env: childEnv });
    process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
    const [code, signal] = await once(child, 'exit');
    await api(instance, 'task', { id: taskId, cohort: launchCohort, durationMs: performance.now() - started, exitCode: code }).catch(() => {});
    process.exitCode = typeof code === 'number' ? code : signal === 'SIGINT' ? 130 : 1;
  } finally {
    process.off('SIGINT', interrupt); process.off('SIGTERM', terminate);
    if (settingsFile) await unlink(settingsFile).catch(() => {});
  }
}
