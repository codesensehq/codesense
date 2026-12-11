---
type: fixed
---

**Unsigned test builds of the Mac app pass a signature check.** A local unsigned build (`pnpm tauri:build:unsigned`) now signs the whole app ad hoc before it builds the disk image, as the CI test builds already did, so `codesign --verify --deep` accepts it.
