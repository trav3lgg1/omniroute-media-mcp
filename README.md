# OmniRoute Media MCP

> **⚠️ CAUTION: HOLY VIBECODE!**  
> *The vibecodometer is peaking.* Built with pure vibes and AI prompts—expect bugs. PRs and issues to fix my mess are gladly accepted!

[![Tests](https://github.com/trav3lgg1/omniroute-media-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/trav3lgg1/omniroute-media-mcp/actions/workflows/test.yml)

Generate images from OpenCode using the connections you already configured in [OmniRoute](https://github.com/cheaper-inference/OmniRoute). Use subscription sign-in such as Codex when your OmniRoute version and account support it. The MCP doesn't sign in to providers, store provider API keys, or automate a browser.

```text
OpenCode ── MCP over stdio ──► OmniRoute ──► selected image model
                   │
                   └── saves the image locally and returns its path
```

## Quick start

1. Use Node.js 22.2.0 or newer and a running OmniRoute instance with an image provider already connected.
2. [Download the release ZIP](https://github.com/trav3lgg1/omniroute-media-mcp/releases/download/v0.2.0/omniroute-media-mcp-v0.2.0.zip), extract it, and open a terminal in the extracted folder. Git is not needed.

   ```sh
   npm ci --ignore-scripts
   ```

3. Add the entry below to `mcp.servers` in your [OpenCode 2 configuration](https://opencode.ai/docs/mcp-servers). Replace the script path with the absolute path to the extracted folder. On Windows, use forward slashes or escape backslashes.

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

4. Confirm the connection with `opencode mcp list`. Try: **“Use `list_image_models` to show OmniRoute's image models.”** Then: **“Use `generate_image` with `codex/gpt-image-2` to draw a ginger cat on a branch and return the file path.”** Replace the model ID with one your account can use.

### Settings

These are environment variables for the MCP server process:

| Variable | Default | Purpose |
| --- | --- | --- |
| `OMNIROUTE_BASE_URL` | `http://127.0.0.1:20128/v1` | OmniRoute's origin, optionally ending in `/v1`. Use HTTPS for a non-loopback host. |
| `OMNIROUTE_API_KEY` | Unset | Your **existing OmniRoute gateway credential**, only if that gateway requires authentication. Set it in the environment that starts the OpenCode service. Never put its value in a shared configuration or repository. |
| `OMNIROUTE_IMAGE_MODEL` | `codex/gpt-image-2` | Default image model as `provider/model`. An explicit `model` argument takes precedence. |
| `OMNIROUTE_OUTPUT_DIR` | MCP process working directory | Destination for images. Set an absolute path to use a fixed directory across projects. |

If the OpenCode service doesn't inherit your shell environment, add `"environment": { "OMNIROUTE_API_KEY": "{file:~/.secrets/omniroute-key}" }` to the MCP entry. This references a private file outside the repository; the file should contain only your existing gateway credential.

## How it behaves

- `list_image_models` returns model IDs advertised by OmniRoute. A listed model is not necessarily connected or included in your subscription; OmniRoute and the provider decide access and quotas.
- `generate_image` accepts `prompt` and an optional `model` ID. It saves inline PNG, JPEG, WebP, or GIF responses and returns an absolute local path, not the image bytes. Models that return only a download URL aren't supported.
- The MCP does not switch models, follow external image URLs, or retry generations. If a call times out, check your OmniRoute usage before trying again: the provider may already have processed it.
- A `401` or `403` points to gateway authentication or access; verify the gateway credential (if required) and your Codex connection. A `429` means the gateway or provider is rate-limiting the request.
- This release supports image creation from text. It doesn't edit images or generate video.

## Development

```sh
npm ci --ignore-scripts
npm test
```

Run these checks from the full source repository; the install ZIP does not contain tests. The tests use a local mock gateway and do not require credentials.

[MIT](LICENSE) · Independent project; not affiliated with OmniRoute or OpenAI.
