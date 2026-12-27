# OmniRoute Media MCP

[![Tests](https://github.com/trav3lgg1/omniroute-media-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/trav3lgg1/omniroute-media-mcp/actions/workflows/test.yml)

Generate a PNG from OpenCode using the Codex connection you already configured in [OmniRoute](https://github.com/cheaper-inference/OmniRoute). No browser automation, no separate OpenAI API key, and no changes to OmniRoute's built-in MCP server.

```text
OpenCode ── MCP over stdio ──► generate_image ──► OmniRoute ──► Codex
                                   │
                                   └── saves PNG locally and returns its path
```

## Quick start

1. Use Node.js 22.2.0 or newer and a running OmniRoute instance. Check that OmniRoute can generate an image with **GPT Image 2 (Codex)**, not the OpenAI API provider. This tool uses your existing Codex connection and its usage limits.
2. Clone and install the tagged release:

   ```sh
   git clone --branch v0.1.0 https://github.com/trav3lgg1/omniroute-media-mcp.git
   cd omniroute-media-mcp
   npm ci --ignore-scripts
   ```

3. Add the entry below to `mcp.servers` in your [OpenCode 2 configuration](https://opencode.ai/docs/mcp-servers). Replace the script path with the absolute path to your checkout. On Windows, use forward slashes or escape backslashes.

   ```jsonc
   {
     "$schema": "https://opencode.ai/config.json",
     "mcp": {
       "servers": {
         "omniroute_media": {
           "type": "local",
           "command": ["node", "/absolute/path/to/omniroute-media-mcp/server.mjs"],
           "protocol": "legacy",
           "codemode": false,
           "timeout": { "execution": 190000 }
         }
       }
     }
   }
   ```

4. Confirm the connection with `opencode mcp list`. Try: **“Use `generate_image` to create a ginger cat sitting on a tree branch. Return the file path.”**

### Settings

These are environment variables for the MCP server process:

| Variable | Default | Purpose |
| --- | --- | --- |
| `OMNIROUTE_BASE_URL` | `http://127.0.0.1:20128/v1` | OmniRoute's origin, optionally ending in `/v1`. Use HTTPS for a non-loopback host. |
| `OMNIROUTE_API_KEY` | Unset | Your **existing OmniRoute gateway credential**, only if that gateway requires authentication. Set it in the environment that starts the OpenCode service. Never put its value in a shared configuration or repository. |
| `OMNIROUTE_OUTPUT_DIR` | MCP process working directory | Destination for PNG files. Set an absolute path to use a fixed directory across projects. |

If the OpenCode service doesn't inherit your shell environment, add `"environment": { "OMNIROUTE_API_KEY": "{file:~/.secrets/omniroute-key}" }` to the MCP entry. This references a private file outside the repository; the file should contain only your existing gateway credential.

## How it behaves

- `generate_image` takes one `prompt`, requests a PNG from `codex/gpt-image-2`, and returns an absolute local path. It doesn't put the image bytes into the model context.
- The tool never falls back to another provider, follows image URLs, or automatically retries generation. If a call times out, check your OmniRoute usage before trying again: the provider may already have processed it.
- A `401` or `403` points to gateway authentication or access; verify the gateway credential (if required) and your Codex connection. A `429` means the gateway or provider is rate-limiting the request.
- v0.1.0 supports image creation from text. It doesn't edit images or generate video.

## Development

```sh
npm ci --ignore-scripts
npm test
```

The integration tests use a local mock gateway. They don't call Codex or require credentials.

[MIT](LICENSE) · Independent project; not affiliated with OmniRoute or OpenAI.
