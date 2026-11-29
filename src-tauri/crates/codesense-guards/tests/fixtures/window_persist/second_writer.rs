// A second writer of the windows file: the guard fails it outside `windows/persist.rs`.
pub fn save(dir: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::write(dir.join("windows.json"), bytes)
}
