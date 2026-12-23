# MCP Config — medium-publisher

Add `medium-publisher-mcp` to any MCP-compatible client. Install from the [publish-agents](https://github.com/paladini/publish-agents) repo (see [docs/setup-guide.md](../../docs/setup-guide.md)).

**Prerequisite:** login once:

```powershell
medium-publisher login
```

Session: `%LOCALAPPDATA%\medium-publisher\storageState.json`

---

## Client configuration

### Claude Desktop

`%APPDATA%\Claude\claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "medium-publisher": {
      "command": "medium-publisher-mcp"
    }
  }
}
```

### Cursor

Settings → MCP → Add Server → Command: `medium-publisher-mcp`

Or in MCP config JSON:

```json
{
  "mcpServers": {
    "medium-publisher": {
      "command": "medium-publisher-mcp"
    }
  }
}
```

### Claude Code

```bash
claude mcp add medium-publisher -- medium-publisher-mcp
```

---

### Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.medium-publisher]
command = "medium-publisher-mcp"
tool_timeout_sec = 900
```

---

## Tools (v1.0.0-beta.1)

| Tool | Description |
|---|---|
| **`medium_publish_from_devto`** | Draft, publish or schedule a DEV.to article |
| `medium_publish` | The same for local Markdown: `title`, `body`, `tags`, `subtitle`, `cover_image` plus `mode`, `schedule_at`… |
| `medium_list_stories` | Read-only list of drafts, scheduled, published and unlisted stories |
| `medium_session_check` | Verify the saved session |
| `medium_import` | Import any public URL without rebuilding its body |
| `medium_extract` | Outline and formatting flags of a draft |
| `medium_fix_draft` | Apply fix actions to a draft |
| `medium_open_draft` | Open a draft in a visible browser |

### Examples

> Save https://dev.to/author/my-post as a Medium draft.

> Schedule https://dev.to/author/my-post on Medium for January 15 at 18:00, São Paulo time.

The default is always a draft. Arguments, result and error codes: [reference](../../docs/medium-publisher.md#mcp-tools).

### Client timeouts

A run takes 1–5 minutes (hard limit: 14). The server sends MCP progress notifications, but some
clients still stop waiting early. In Codex, set `tool_timeout_sec = 900` for this server in
`~/.codex/config.toml`. If a client gives up, call the tool again with the same arguments: it
resumes the same draft and never publishes twice.

---

## Authentication

No Medium API key. Cookies from `medium-publisher login`. Do not commit `storageState.json`.

---

## Documentation

- [medium-publisher reference](../../docs/medium-publisher.md)
- [DEV.to → Medium guide](../../docs/devto-to-medium.md)
