#!/usr/bin/env node
/**
 * Runs the built file the ways people do: a report, saving it, the history, a comparison and
 * the MCP server. Plain JavaScript without packages, so that it runs on the oldest Node.js
 * that the package promises to work with.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const path = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));
const FILE = path('dist/tickdoctor.mjs');
const REPORT = path('test/support/fixture.sparkprofile');

const home = await mkdtemp(join(tmpdir(), 'tickdoctor-smoke-'));
const env = { ...process.env, TICKDOCTOR_HOME: home };
delete env.TICKDOCTOR_CONFIG;

function run(...args) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [FILE, ...args], { encoding: 'utf8', env, maxBuffer: 1 << 26 });
    assert.equal(status, 0, `${args.join(' ')}\n${stderr}`);
    return stdout;
}

/** Starts the server, asks it about the report and a saved result, and closes it. */
async function askServer(saved) {
    const server = spawn(process.execPath, [FILE, 'mcp'], { env, stdio: ['pipe', 'pipe', 'inherit'], timeout: 60_000 });
    const answers = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    let id = 0;
    const send = (message) => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    const ask = async (method, params) => {
        send({ id: ++id, method, params });
        const { value } = await answers.next();
        const { result, error } = JSON.parse(value);
        assert.ok(result && !result.isError, `${method} ${JSON.stringify(error ?? result)}`);
        return result;
    };
    await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } });
    send({ method: 'notifications/initialized' });
    assert.equal((await ask('tools/list', {})).tools.length, 8);
    for (const [name, input] of [['diagnose', { report: REPORT }], ['compare_reports', { before: [saved], after: [REPORT] }], ['server_history', { server: 'smoke' }], ['describe_server', { report: REPORT }]]) {
        await ask('tools/call', { name, arguments: input });
    }
    server.stdin.end();
}

try {
    assert.ok(run(REPORT).includes('add --details'));
    assert.ok(run(REPORT, '--details').includes('Details'));
    run(REPORT, '--save', 'smoke');
    const { trend } = JSON.parse(run('history', 'smoke', '--json'));
    const saved = `saved:smoke/${trend.points[0].id}`;
    assert.ok(run('history', 'smoke').includes('History of smoke'));
    assert.equal(JSON.parse(run('compare', saved, REPORT, '--json')).format, 'tickdoctor');
    await askServer(saved);
    process.stdout.write('the built file works\n');
} finally {
    await rm(home, { recursive: true, force: true });
}
