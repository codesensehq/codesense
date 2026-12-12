// A builder held in a variable that sizes, maximizes and fills the screen: all three fail. A
// window's inner_size getter and a builder's title pass.
fn open(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
    let mut builder = tauri::WebviewWindowBuilder::new(app, "pane-x", tauri::WebviewUrl::App("index.html".into()));
    builder = builder.title("CodeSense");
    builder = builder.inner_size(800.0, 600.0);
    builder = builder.maximized(true);
    builder = builder.fullscreen(false);
    let _ = window.inner_size();
    let _ = builder.build();
}
