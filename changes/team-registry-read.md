---
type: added
---

**Agents can read every team's declaration.** A team can say what it does in `<team>/config/team.yaml`: its title, the work it takes, its lead agent and the pages its work opens in. The new `agent_team_list` and `agent_team_get` tools read every synced team that way, check each declaration and give the reason when one is invalid, and list a team with no file yet from `teams.yml`. Each team comes with its running leads, found by their work items. Reading writes nothing. See "Declare a team" in the docs.
