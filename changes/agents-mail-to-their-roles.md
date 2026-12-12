---
type: added
---

**Mail to a role waits for whoever holds it.** `send_message` takes `to: "role:x"`: the message goes to the role's current holder, and with no holder it waits and is delivered when a session next takes the role. Work the last holder accepted but did not finish passes to the next one. In the Inbox, a conversation with a session that holds a role is the role's: it joins the messages sent to the role in one thread, the thread says who holds the role (or "no one right now · messages will wait"), and a reply goes to the role. Messages to a session by handle or id work as before. An agent's row in the Agents list shows the role's name, and its ⋯ menu releases the role.
