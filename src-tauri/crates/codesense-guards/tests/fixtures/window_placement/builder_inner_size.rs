// A builder chain that sizes its window: fails.
fn open(app: &tauri::AppHandle) {
    let _ = tauri::WebviewWindowBuilder::new(app, "pane-x", tauri::WebviewUrl::App("index.html".into()))
        .title("CodeSense")
        .inner_size(800.0, 600.0)
        .build();
}
