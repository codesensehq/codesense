---
type: security
---

**Agents can't type past a permission prompt.** While an agent's terminal waits on a permission prompt, text, keys and prompts that other agents, pages or a dashboard send to it are refused with "waiting on a permission ask" instead of being typed, so they can't approve it; you answer it on its card or in the terminal, and Escape and Ctrl-C still get through. An agent's answer to a prompt is typed only when the terminal shows that same prompt, so a faked prompt can't get its call approved. An agent's allow is refused for any wrapped or multi-line command. Most commands wider than the terminal wrap, so you answer those. The per-launch hook token keeps other tabs and pages from faking one, though a program running as you can still read it.
