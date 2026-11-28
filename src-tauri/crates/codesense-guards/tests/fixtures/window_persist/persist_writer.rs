// The one writer: `windows/persist.rs` names the windows file in a private constant that only
// its private writer fns use.
const FILE_NAME: &str = "windows.json";

fn write_windows_file(dir: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::write(dir.join(FILE_NAME), bytes)
}

pub fn save(dir: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    write_windows_file(dir, bytes)
}
