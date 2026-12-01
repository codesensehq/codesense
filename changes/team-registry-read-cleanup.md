---
type: changed
---

**Team registry reads.** A `team.yaml` that can't be read now names the field that failed, for example ``team.yaml can't be read at `lead`: …``. An invalid declaration no longer lists views that lead out of its team folder. `agent_team_get` reads only the team it is asked for, and the registry no longer reads `teams.yml` a second time.
