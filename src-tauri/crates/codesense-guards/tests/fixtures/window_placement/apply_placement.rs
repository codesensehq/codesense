// Seeded as windows/placement.rs: its own calls pass.
fn apply_placement(window: &tauri::WebviewWindow, position: tauri::Position, size: tauri::Size) {
    let _ = tauri::WebviewWindow::set_position(window, position.clone());
    let _ = tauri::WebviewWindow::set_size(window, size);
    let _ = window.set_position(position);
    let _ = window.maximize();
}
