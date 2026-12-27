import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const serverPath = fileURLToPath(new URL('../server.mjs', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const badChecksum = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aWQAAAAASUVORK5CYII=';
const badChunkLength = Buffer.from(png);
badChunkLength.writeUInt32BE(0x7fffffff, 33);

test('stdio image generation and trust boundaries', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'omniroute-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let mode = 'success';
  let encoded = png.toString('base64');
  let requests = 0;
  let lastRequest;
  const http = createServer(async (req, res) => {
    requests++;
    let body = '';
    for await (const chunk of req) body += chunk;
    lastRequest = { url: req.url, authorization: req.headers.authorization, body: JSON.parse(body) };
    if (mode === 'auth') {
      res.writeHead(401).end('secret upstream response');
    } else {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ b64_json: encoded }] }));
    }
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => http.close(resolve)));
  const transport = new StdioClientTransport({
    command: process.execPath, args: [serverPath],
    env: { ...process.env, OMNIROUTE_BASE_URL: `http://127.0.0.1:${http.address().port}/v1`, OMNIROUTE_OUTPUT_DIR: path.join(dir, 'images'), OMNIROUTE_API_KEY: 'test-router-key' }
  });
  const client = new Client({ name: 'integration-test', version: '1.0.0' });
  await client.connect(transport);
  t.after(() => client.close());

  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['generate_image']);
  const success = await client.callTool({ name: 'generate_image', arguments: { prompt: '  a small tree  ' } });
  assert.equal(success.isError, undefined);
  const output = success.content[0].text;
  assert.match(path.basename(output), /^omniroute-[\da-f-]+\.png$/);
  assert.equal(path.dirname(output), path.join(dir, 'images'));
  assert.deepEqual(await readFile(output), png);
  assert.deepEqual(lastRequest, {
    url: '/v1/images/generations', authorization: 'Bearer test-router-key',
    body: { model: 'codex/gpt-image-2', prompt: 'a small tree', size: '1024x1024', output_format: 'png' }
  });
  for (const invalid of ['bm90IGEgcG5n', badChecksum, badChunkLength.toString('base64')]) {
    encoded = invalid;
    const result = await client.callTool({ name: 'generate_image', arguments: { prompt: 'test' } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /invalid PNG/);
    assert.deepEqual(await readdir(path.dirname(output)), [path.basename(output)]);
  }
  mode = 'auth';
  const auth = await client.callTool({ name: 'generate_image', arguments: { prompt: 'test' } });
  assert.equal(auth.isError, true);
  assert.match(auth.content[0].text, /authentication failed/);
  assert.doesNotMatch(JSON.stringify(auth), /secret upstream response|test-router-key/);
  const before = requests;
  const rejected = await client.callTool({ name: 'generate_image', arguments: { prompt: 'test', model: 'other' } });
  assert.equal(rejected.isError, true);
  assert.equal(requests, before);
});
