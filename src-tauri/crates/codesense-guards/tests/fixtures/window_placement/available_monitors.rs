// Seeded: the one read of the monitor list.
fn read(main: &tauri::WebviewWindow) -> Vec<tauri::Monitor> {
    tauri::WebviewWindow::available_monitors(main).unwrap_or_default()
}
