// A window file that builds a path into the Layout folder: the guard fails it under `windows/`.
pub fn layout_file(scratch: &std::path::Path, id: &str) -> std::path::PathBuf {
    scratch
        .join("config")
        .join("layouts")
        .join(format!("{id}.json"))
}
