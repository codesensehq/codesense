// SPDX-License-Identifier: MIT
//! Office packages built in memory, for tests here and in crates that use this one
//! (`testutil` feature).

use std::io::{Cursor, Write};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

/// A minimal Office package: `parts` in order, deflated, with `[Content_Types].xml` first.
pub fn package_bytes(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let types: &[u8] = br#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#;
    for (name, bytes) in
        std::iter::once(("[Content_Types].xml", types)).chain(parts.iter().copied())
    {
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        writer.start_file(name, options).unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap().into_inner()
}
