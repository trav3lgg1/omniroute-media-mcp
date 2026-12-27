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

function validModel(model) {
  return typeof model === 'string' && model.length <= 256 &&
    model.includes('/') && !/[^A-Za-z0-9._@:/-]/.test(model) &&
    model.split('/').every(segment => segment && !segment.startsWith('.') && !segment.includes('..'));
}

function imageExtension(image) {
  if (hasIntactPngChunks(image)) return 'png';
  // shortcut: validate container boundaries, not decoded pixels; use a decoder if reading pixels.
  if (image.length >= 4 && image[0] === 0xff && image[1] === 0xd8 && image[image.length - 2] === 0xff && image[image.length - 1] === 0xd9) return 'jpg';
  if (image.length >= 20 && image.toString('latin1', 0, 4) === 'RIFF' && image.readUInt32LE(4) + 8 === image.length && image.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (image.length >= 14 && ['GIF87a', 'GIF89a'].includes(image.toString('latin1', 0, 6)) && image[image.length - 1] === 0x3b) return 'gif';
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

async function request(catalog, cancelled, body) {
  let url;
  try { url = endpoint(); } catch { throw new ImageError('Invalid OMNIROUTE_BASE_URL'); }
  const headers = { 'content-type': 'application/json' };
  if (process.env.OMNIROUTE_API_KEY) headers.authorization = `Bearer ${process.env.OMNIROUTE_API_KEY}`;
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(catalog ? 30000 : 180000)]);
  let response;
  try {
    response = await fetch(url, { method: catalog ? 'GET' : 'POST', headers, redirect: 'error', signal,
      ...(catalog ? {} : { body: JSON.stringify(body) }) });
  } catch { throw new ImageError('Could not complete the OmniRoute request'); }
  if (!response.ok) {
    await response.body?.cancel();
    const message = { 401: 'authentication failed', 403: 'access denied', 429: 'rate limit exceeded' }[response.status] ?? `HTTP ${response.status}`;
    throw new ImageError(`OmniRoute ${message}`);
  }
  return { result: await readJson(response), signal };
}

const server = new McpServer({ name: 'omniroute-media-mcp', version: '0.2.0' });
server.registerTool('list_image_models', {
  description: 'List image model identifiers advertised by OmniRoute; availability does not guarantee authorization.',
  inputSchema: z.strictObject({})
}, async (_, { signal }) => {
  try {
    const { result } = await request(true, signal);
    if (!Array.isArray(result?.data)) throw new ImageError('Upstream returned an invalid model catalog');
    const ids = [...new Set(result.data.map(item => item?.id).filter(validModel))];
    return { content: [{ type: 'text', text: JSON.stringify(ids) }] };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error instanceof ImageError ? error.message : 'Model listing did not complete' }] };
  }
});

server.registerTool('generate_image', {
  description: 'Generate an image through OmniRoute and return its local file path. Use the configured default unless a model is requested.',
  inputSchema: z.strictObject({
    prompt: z.string().trim().min(1).max(8000),
    model: z.string().max(256).describe('Optional provider/model ID from OmniRoute.').optional()
  })
}, async ({ prompt, model }, { signal: cancelled }) => {
  try {
    model ??= process.env.OMNIROUTE_IMAGE_MODEL ?? 'codex/gpt-image-2';
    if (!validModel(model)) throw new ImageError('Invalid image model identifier');
    const { result, signal } = await request(false, cancelled, { model, prompt, response_format: 'b64_json' });
    const item = result?.data?.[0];
    let encoded = item?.b64_json;
    let declared;
    if (encoded === undefined && typeof item?.url === 'string') {
      const comma = item.url.indexOf(',');
      const match = comma > 0 && comma <= 24 && /^data:image\/(png|jpeg|webp|gif);base64$/.exec(item.url.slice(0, comma));
      if (!match) throw new ImageError('Upstream returned an unsupported image URL');
      declared = match[1];
      encoded = item.url.slice(comma + 1);
    }
    if (typeof encoded !== 'string' || encoded.length % 4 !== 0) {
      throw new ImageError('Upstream returned an invalid or unsupported image');
    }
    const image = Buffer.from(encoded, 'base64');
    const extension = imageExtension(image);
    if (image.toString('base64') !== encoded || !extension || (declared && (declared === 'jpeg' ? 'jpg' : declared) !== extension)) {
      throw new ImageError('Upstream returned an invalid or unsupported image');
    }
    const directory = path.resolve(process.env.OMNIROUTE_OUTPUT_DIR || process.cwd());
    const filename = path.join(directory, `omniroute-${randomUUID()}.${extension}`);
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
