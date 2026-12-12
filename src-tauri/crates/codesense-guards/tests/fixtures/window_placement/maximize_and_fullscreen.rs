// Seeded as a file outside placement.rs: both calls fail.
fn grow(window: &tauri::WebviewWindow) {
    let _ = window.maximize();
    let _ = tauri::WebviewWindow::set_fullscreen(window, true);
}
