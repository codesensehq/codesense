// Seeded: the restore reads the list through placement's one reader.
fn restore(app: &tauri::AppHandle) {
    let monitors = placement::read_monitors(app);
    let placed = placement::place(None, Anchor::MainDefault, &monitors, CoordSpace::Points);
}
