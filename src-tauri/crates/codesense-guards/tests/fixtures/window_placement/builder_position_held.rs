// A builder held in a variable that is placed with a two-argument position: it fails. An
// iterator's one-argument position and a store's three-argument one pass.
fn open(builder: tauri::WebviewWindowBuilder, items: &[u32], store: &Store) {
    let builder = builder.position(10.0, 20.0);
    let _ = items.iter().position(|item| *item == 3);
    let _ = store.position("ws", "handle", "sid");
    let _ = builder.build();
}
