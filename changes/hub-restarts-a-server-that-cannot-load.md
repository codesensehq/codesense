---
type: fixed
---

**A hub server that can no longer load its own code restarts.** A command (stdio) MCP server whose install changed under it, for example a uv cache cleared while it ran, used to stay "Connected" and fail every call with "No module named …". The hub now stops that child and starts a new one; a tile's or app's read is tried once more on it, and an agent's next call reaches the new child.
