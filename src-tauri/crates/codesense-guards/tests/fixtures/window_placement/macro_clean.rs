// Macro bodies with no watched call pass: a getter, an iterator's position, a title.
fn read(window: &tauri::WebviewWindow, items: &[u32]) {
    log!("{:?}", window.inner_size());
    let _ = vec![items.iter().position(|item| *item == 3)];
    weird!(=> window.title(), items.iter().position(|i| *i == 1));
}
