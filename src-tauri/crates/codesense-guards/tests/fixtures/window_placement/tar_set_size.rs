// A tar header's size, not a window's: passes in a listed file, fails in any other.
fn header(contents: &[u8]) -> tar::Header {
    let mut header = tar::Header::new_gnu();
    header.set_size(contents.len() as u64);
    header
}
