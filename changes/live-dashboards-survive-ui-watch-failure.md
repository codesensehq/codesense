---
type: fixed
---

**Live dashboards keep updating when shared UI state can't be watched.** If watching shared UI state failed to start, every live dashboard subscription failed with it until the page reloaded; now the failure is logged and dashboards keep receiving their data.
