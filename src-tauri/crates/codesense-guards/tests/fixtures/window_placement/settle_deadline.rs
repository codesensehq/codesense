// Seeded: the settle window is a deadline on the entry, read when the next event arrives, and
// the geometry flush sleeps once, outside any loop.
fn apply_tracked(locked: &mut Locked, label: &str, now: Instant) {
    Locked::settle(locked, label, now + SETTLE);
}

fn arm_geometry_flush(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(GEOMETRY_DEBOUNCE_MS)).await;
        flush_geometry(&app);
    });
}
