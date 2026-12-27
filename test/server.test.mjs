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
  let urlResult;
  const http = createServer(async (req, res) => {
    requests++;
    let body = '';
    for await (const chunk of req) body += chunk;
    lastRequest = { url: req.url, authorization: req.headers.authorization, body: body ? JSON.parse(body) : undefined };
    if (mode === 'auth') {
      res.writeHead(401).end('secret upstream response');
    } else if (req.method === 'GET') {
      res.writeHead(200).end(JSON.stringify({ data: [{ id: 'zenmux/openai/gpt-image-2', owned_by: 'secret' }, { id: 'zenmux/openai/gpt-image-2' }, { id: '../bad' }, { id: 'https://bad' }, { id: 'evil/ bad' }] }));
    } else {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [urlResult ? { url: urlResult } : { b64_json: encoded }] }));
    }
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => http.close(resolve)));
  const transport = new StdioClientTransport({
    command: process.execPath, args: [serverPath],
    env: { ...process.env, OMNIROUTE_IMAGE_MODEL: 'codex/gpt-image-2', OMNIROUTE_BASE_URL: `http://127.0.0.1:${http.address().port}/v1`, OMNIROUTE_OUTPUT_DIR: path.join(dir, 'images'), OMNIROUTE_API_KEY: 'test-router-key' }
  });
  const client = new Client({ name: 'integration-test', version: '1.0.0' });
  await client.connect(transport);
  t.after(() => client.close());

  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), ['generate_image', 'list_image_models']);
  const success = await client.callTool({ name: 'generate_image', arguments: { prompt: '  a small tree  ' } });
  assert.equal(success.isError, undefined);
  const output = success.content[0].text;
  assert.match(path.basename(output), /^omniroute-[\da-f-]+\.png$/);
  assert.equal(path.dirname(output), path.join(dir, 'images'));
  assert.deepEqual(await readFile(output), png);
  assert.deepEqual(lastRequest, {
    url: '/v1/images/generations', authorization: 'Bearer test-router-key',
    body: { model: 'codex/gpt-image-2', prompt: 'a small tree', response_format: 'b64_json' }
  });
  const catalog = await client.callTool({ name: 'list_image_models', arguments: {} });
  assert.deepEqual(JSON.parse(catalog.content[0].text), ['zenmux/openai/gpt-image-2']);
  assert.equal(lastRequest.url, '/v1/images/generations');
  assert.equal(lastRequest.authorization, 'Bearer test-router-key');
  const beforeAlternate = requests;
  const alternate = await client.callTool({ name: 'generate_image', arguments: { prompt: 'test', model: 'zenmux/openai/gpt-image-2' } });
  assert.equal(alternate.isError, undefined);
  assert.equal(requests, beforeAlternate + 1);
  assert.deepEqual(lastRequest.body, { model: 'zenmux/openai/gpt-image-2', prompt: 'test', response_format: 'b64_json' });
  await rm(alternate.content[0].text);
  for (const invalid of ['bm90IGEgcG5n', badChecksum, badChunkLength.toString('base64')]) {
    encoded = invalid;
    const result = await client.callTool({ name: 'generate_image', arguments: { prompt: 'test' } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /invalid or unsupported image/);
    assert.deepEqual(await readdir(path.dirname(output)), [path.basename(output)]);
  }
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  urlResult = `data:image/gif;base64,${gif.toString('base64')}`;
  const gifResult = await client.callTool({ name: 'generate_image', arguments: { prompt: 'test' } });
  assert.match(gifResult.content[0].text, /\.gif$/);
  assert.deepEqual(await readFile(gifResult.content[0].text), gif);
  urlResult = 'http://127.0.0.1:1/secret';
  const beforeUrl = requests;
  const rejectedUrl = await client.callTool({ name: 'generate_image', arguments: { prompt: 'test' } });
  assert.equal(rejectedUrl.isError, true);
  assert.match(rejectedUrl.content[0].text, /unsupported image URL/);
  assert.equal(requests, beforeUrl + 1);
  urlResult = undefined;
  mode = 'auth';
  const auth = await client.callTool({ name: 'generate_image', arguments: { prompt: 'test' } });
  assert.equal(auth.isError, true);
  assert.match(auth.content[0].text, /authentication failed/);
  assert.doesNotMatch(JSON.stringify(auth), /secret upstream response|test-router-key/);
  const before = requests;
  for (const model of ['other', '../bad', 'https://example.com/image', 'a/%2e%2e', 'a/ b', 'a/../b', 'a/\nb', 'a/b\n', 'a/' + 'x'.repeat(257)]) {
    const rejected = await client.callTool({ name: 'generate_image', arguments: { prompt: 'test', model } });
    assert.equal(rejected.isError, true);
  }
  assert.equal(requests, before);
  mode = 'success';
  encoded = png.toString('base64');
  for (const configured of [undefined, 'provider/image-v2']) {
    const env = { ...process.env, OMNIROUTE_BASE_URL: `http://127.0.0.1:${http.address().port}/v1`, OMNIROUTE_OUTPUT_DIR: path.join(dir, 'images') };
    if (configured === undefined) delete env.OMNIROUTE_IMAGE_MODEL;
    else env.OMNIROUTE_IMAGE_MODEL = configured;
    const other = new Client({ name: 'default-test', version: '1.0.0' });
    await other.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath], env }));
    try {
      const result = await other.callTool({ name: 'generate_image', arguments: { prompt: 'test' } });
      assert.equal(result.isError, undefined);
      assert.equal(lastRequest.body.model, configured ?? 'codex/gpt-image-2');
    } finally { await other.close(); }
  }
});
