// Iterator::position and a store's three-argument position are not a window builder's.
fn find(items: &[u32], store: &Store) -> Option<usize> {
    let _ = store.position("ws", "handle", "sid");
    items.iter().position(|item| *item == 3)
}
