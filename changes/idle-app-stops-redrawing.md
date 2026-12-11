---
type: fixed
---

**The app no longer redraws itself while idle.** A tab bar re-measured its tabs every frame even when nothing changed, which kept the whole window redrawing about 240 times a second. It now measures only when a tab or the bar actually changes size.
