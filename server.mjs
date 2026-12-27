import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const MAX_BODY = 25 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

class ImageError extends Error {}

function hasIntactPngChunks(image) {
  if (!image.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return false;
  // shortcut: validate chunk integrity, not pixel decoding; use a decoder if reading pixels.
  let hasImageData = false;
  for (let offset = PNG_SIGNATURE.length; offset + 12 <= image.length;) {
    const length = image.readUInt32BE(offset);
    const end = offset + 8 + length;
    if (end + 4 > image.length || crc32(image.subarray(offset + 4, end)) !== image.readUInt32BE(end)) return false;
    const type = image.toString('latin1', offset + 4, offset + 8);
    if (offset === PNG_SIGNATURE.length ? type !== 'IHDR' || length !== 13 : type === 'IHDR') return false;
    if (type === 'IDAT' && length > 0) hasImageData = true;
    if (type === 'IEND') return hasImageData && length === 0 && end + 4 === image.length;
    offset = end + 4;
  }
  return false;
}

function endpoint() {
  const url = new URL(process.env.OMNIROUTE_BASE_URL ?? 'http://127.0.0.1:20128/v1');
  if (url.username || url.password || url.search || url.hash || !['/', '/v1', '/v1/'].includes(url.pathname) ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new ImageError('Invalid OMNIROUTE_BASE_URL');
  }
  url.pathname = '/v1/images/generations';
  return url;
}

async function readJson(response) {
  const length = response.headers.get('content-length');
  if (length && Number(length) > MAX_BODY) {
    await response.body?.cancel();
    throw new ImageError('Upstream response is too large');
  }
  if (!response.body) throw new ImageError('Upstream returned no image data');
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > MAX_BODY) throw new ImageError('Upstream response is too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ImageError('Upstream returned invalid JSON');
  }
}

const server = new McpServer({ name: 'omniroute-media-mcp', version: '0.1.0' });
server.registerTool('generate_image', {
  description: 'Generate an image through OmniRoute and save it locally.',
  inputSchema: z.strictObject({ prompt: z.string().trim().min(1).max(8000) })
}, async ({ prompt }, { signal: cancelled }) => {
  try {
    let url;
    try { url = endpoint(); } catch { throw new ImageError('Invalid OMNIROUTE_BASE_URL'); }
    const headers = { 'content-type': 'application/json' };
    if (process.env.OMNIROUTE_API_KEY) headers.authorization = `Bearer ${process.env.OMNIROUTE_API_KEY}`;
    const signal = AbortSignal.any([cancelled, AbortSignal.timeout(180000)]);
    let response;
    try {
      response = await fetch(url, {
        method: 'POST', headers, redirect: 'error', signal,
        body: JSON.stringify({ model: 'codex/gpt-image-2', prompt, size: '1024x1024', output_format: 'png' })
      });
    } catch {
      throw new ImageError('Could not complete the OmniRoute request');
    }
    if (!response.ok) {
      await response.body?.cancel();
      const message = { 401: 'authentication failed', 403: 'access denied', 429: 'rate limit exceeded' }[response.status] ?? `HTTP ${response.status}`;
      throw new ImageError(`OmniRoute ${message}`);
    }
    const result = await readJson(response);
    const encoded = result?.data?.[0]?.b64_json;
    if (typeof encoded !== 'string' || encoded.length % 4 !== 0) {
      throw new ImageError('Upstream returned an invalid PNG');
    }
    const image = Buffer.from(encoded, 'base64');
    if (image.toString('base64') !== encoded || !hasIntactPngChunks(image)) {
      throw new ImageError('Upstream returned an invalid PNG');
    }
    const directory = path.resolve(process.env.OMNIROUTE_OUTPUT_DIR || process.cwd());
    const filename = path.join(directory, `omniroute-${randomUUID()}.png`);
    try {
      await mkdir(directory, { recursive: true });
      signal.throwIfAborted();
      await writeFile(filename, image, { flag: 'wx', mode: 0o600 });
    } catch {
      if (signal.aborted) throw signal.reason;
      throw new ImageError('Unable to save image to output directory');
    }
    return { content: [{ type: 'text', text: filename }] };
  } catch (error) {
    const message = error instanceof ImageError ? error.message : 'Image generation did not complete';
    return { isError: true, content: [{ type: 'text', text: message }] };
  }
});

await server.connect(new StdioServerTransport());
