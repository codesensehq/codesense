// Seeded: a second runner of the monitor step.
fn on_moved(app: &tauri::AppHandle, registry: &WindowRegistry) {
    windows::placement::run_monitor_step(app, registry, std::time::Instant::now());
}
