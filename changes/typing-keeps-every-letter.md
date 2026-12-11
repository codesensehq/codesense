---
type: fixed
---

**Typing fast no longer drops letters.** With the browser engine running, CodeSense woke its main thread 100 times a second to give the engine time, which could interrupt text input everywhere: chats, notes and other fields. The engine now runs only when it has work, and not at all while no Browser tab is open.
