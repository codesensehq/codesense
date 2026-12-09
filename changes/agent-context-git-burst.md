---
type: fixed
---

**A burst of file changes no longer starts hundreds of git processes.** With the Files view's Agent context filter on, the app re-read every agent's context at once on each change and ran one git ignore check per folder, so a busy moment could hang chat and agents' tools. It now runs one check per read, at most 4 of these git processes at once across the app, two agents' reads at a time with one waiting per agent, and skips changes outside every agent's context.
