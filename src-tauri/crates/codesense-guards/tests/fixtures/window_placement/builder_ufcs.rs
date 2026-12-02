// Builder calls by path: both fail.
fn open(app: &tauri::AppHandle) {
    let builder = tauri::WebviewWindowBuilder::new(app, "pane-x", tauri::WebviewUrl::App("index.html".into()));
    let builder = tauri::WebviewWindowBuilder::inner_size(builder, 800.0, 600.0);
    let builder = WebviewWindowBuilder::position(builder, 10.0, 10.0);
    let _ = tauri::WebviewWindowBuilder::build(builder);
}
