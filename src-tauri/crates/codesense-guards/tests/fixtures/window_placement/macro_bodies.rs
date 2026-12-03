// Watched calls inside macro bodies: eight fail. `format!` arguments parse as expressions, the
// `run_on_main!` body parses as statements, and `weird!` parses as neither.
fn open(app: &tauri::AppHandle, window: &tauri::WebviewWindow, builder: tauri::WebviewWindowBuilder) {
    let _ = format!("{:?}", window.set_size(a));
    run_on_main!(app, {
        let built = builder.inner_size(800.0, 600.0);
        built.position(1.0, 2.0)
    });
    weird!(=> window.maximize(), builder.maximized(true), [window.set_size(b)]);
    weird!(=> app.available_monitors(), run_monitor_step(&app));
}
