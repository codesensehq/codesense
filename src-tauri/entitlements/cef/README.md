# The browser engine's helper entitlements

`scripts/sign-cef-helpers.sh` signs each of CEF's helper apps with the file named for its suffix:

| Helper app | File | Why |
|---|---|---|
| `CodeSense Helper.app` | `helper.plist` | none needed (utility processes) |
| `CodeSense Helper (GPU).app` | `gpu.plist` | `allow-jit`: the GPU process compiles shaders |
| `CodeSense Helper (Renderer).app` | `renderer.plist` | `allow-jit`: V8 |
| `CodeSense Helper (Plugin).app` | `plugin.plist` | `allow-unsigned-executable-memory` and `disable-library-validation`, as Chromium's own plugin helper |
| `CodeSense Helper (Alerts).app` | `alerts.plist` | none needed |

The app itself uses `../app.plist` (`allow-jit`, for the engine in the main process). With a
Developer ID, the app, the framework and the helpers share one Team ID, so library validation
passes and only the Plugin helper turns it off.
