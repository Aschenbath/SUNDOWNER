import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const readText = (file) => readFileSync(join(root, file), 'utf8');
const startCommand = JSON.parse(readText('package.json')).scripts['start:docker'].trim().split(/\s+/);

function requestRuntime(url, options = {}) {
  // Other suites mock global fetch; exercise the real server independently of them.
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { ...options, agent: false }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
      response.on('error', reject);
    });
    request.on('error', reject);
    request.setTimeout(5000, () => request.destroy(new Error('Local runtime request timed out')));
    request.end();
  });
}

describe('local runtime deployment', () => {
  it('starts with the Node executable selected by the operator', () => {
    assert.equal(startCommand[0], 'node');
  });

  it('sets the container listening port to the port published by Compose', () => {
    const dockerfile = readText('Dockerfile');
    const exposedPort = dockerfile.match(/^EXPOSE\s+(\d+)\s*$/m)?.[1];
    const configuredPort = dockerfile.match(/^ENV\s+PORT=(\d+)\s*$/m)?.[1];
    const publishedPort = readText('docker-compose.yml').match(/"\d+:(\d+)"/)?.[1];

    assert.ok(exposedPort, 'the image must declare its service port');
    assert.equal(configuredPort, exposedPort, 'the Node server must listen on the exposed port');
    assert.equal(publishedPort, exposedPort, 'Compose must publish the listening port');
  });
});

describe('local runtime health routes', function () {
  this.timeout(10000);
  let fixture;
  let server;
  let origin;

  before(async () => {
    const localDir = join(root, '.local');
    mkdirSync(localDir, { recursive: true });
    fixture = mkdtempSync(join(localDir, 'runtime-test-'));
    for (const file of [
      'server/index.js',
      'server/register.mjs',
      'server/loader.mjs',
      'server/sqliteD1.js',
      'server/r2Storage.js',
      'functions/health.js',
      'functions/health.html.js',
    ]) {
      const destination = join(fixture, file);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(join(root, file), destination);
    }
    writeFileSync(join(fixture, 'package.json'), '{"type":"module"}');
    writeFileSync(join(fixture, 'index.html'), '<!doctype html><title>Runtime fixture</title>');

    // The fixture uses only generated SQLite/R2 data and the real health handlers.
    server = spawn(process.execPath, startCommand.slice(1), {
      cwd: fixture,
      env: { ...process.env, PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    origin = await new Promise((resolve, reject) => {
      let output = '';
      const timeout = setTimeout(() => reject(new Error(`Runtime startup timed out: ${output}`)), 7000);
      server.stdout.on('data', (chunk) => {
        output += chunk.toString();
        const match = output.match(/Server running at http:\/\/0\.0\.0\.0:(\d+)/);
        if (match) {
          clearTimeout(timeout);
          resolve(`http://127.0.0.1:${match[1]}`);
        }
      });
      server.stderr.on('data', (chunk) => { output += chunk.toString(); });
      server.once('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      server.once('exit', (code) => {
        clearTimeout(timeout);
        reject(new Error(`Runtime exited with ${code}: ${output}`));
      });
    });
  });

  after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    if (fixture) rmSync(fixture, { recursive: true, force: true });
  });

  it('honors PORT=0 by listening on an assigned port instead of the local default', () => {
    assert.notEqual(new URL(origin).port, '0');
    assert.notEqual(new URL(origin).port, '8787');
  });

  for (const path of ['/health', '/health.html']) {
    it(`returns the health response for GET ${path}`, async () => {
      const response = await requestRuntime(`${origin}${path}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(response.body, 'OK');
    });

    it(`supports HEAD ${path} without a response body`, async () => {
      const response = await requestRuntime(`${origin}${path}`, { method: 'HEAD' });
      assert.equal(response.status, 200);
      assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');
      assert.equal(response.body, '');
    });

    it(`rejects POST ${path} with the health route's method policy`, async () => {
      const response = await requestRuntime(`${origin}${path}`, { method: 'POST' });
      assert.equal(response.status, 405);
      assert.equal(response.headers.allow, 'GET, HEAD');
    });
  }

  it('keeps the SPA fallback available for other page paths', async () => {
    const response = await requestRuntime(`${origin}/healthy`);
    assert.equal(response.status, 200);
    assert.match(response.headers['content-type'], /^text\/html/);
    assert.match(response.body, /Runtime fixture/);
  });
});
