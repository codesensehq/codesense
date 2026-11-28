// The one writer: `windows/persist.rs` may name the windows file.
const FILE_NAME: &str = "windows.json";

pub fn save(dir: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::write(dir.join(FILE_NAME), bytes)
}
