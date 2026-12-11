// SPDX-License-Identifier: MIT
//! The zip package behind a `.docx` or `.xlsx`: opened behind a [`Guard`], read part by part,
//! and written back with only the changed parts rewritten.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// Why a package could not be opened, read or written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OfficeError {
    /// Not an Office package: not a zip, or a zip with no `[Content_Types].xml`.
    NotOffice,
    /// Over a [`Guard`] limit; names which.
    TooLarge(String),
    /// The file changed on disk since it was read, so a write would lose that change.
    Changed,
    Io(String),
    Corrupt(String),
}

impl fmt::Display for OfficeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotOffice => f.write_str("not an Office document"),
            Self::TooLarge(what) => write!(f, "the document is too large to open here ({what})"),
            Self::Changed => f.write_str("the document changed since it was read; read it again"),
            Self::Io(why) => write!(f, "could not read or write the document: {why}"),
            Self::Corrupt(why) => write!(f, "the document is damaged: {why}"),
        }
    }
}

impl std::error::Error for OfficeError {}

fn corrupt(error: zip::result::ZipError) -> OfficeError {
    OfficeError::Corrupt(error.to_string())
}

fn io(error: std::io::Error) -> OfficeError {
    OfficeError::Io(error.to_string())
}

/// Limits a package must keep before anything is unpacked: a small file can expand enormously.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Guard {
    pub max_entries: usize,
    /// The sum of every entry's unpacked size, and the largest file read at all.
    pub max_unpacked: u64,
    /// The largest single part read.
    pub max_part: u64,
}

impl Guard {
    pub const DEFAULT: Guard = Guard {
        max_entries: 10_000,
        max_unpacked: 512 * 1024 * 1024,
        max_part: 128 * 1024 * 1024,
    };
}

/// An open Office package: the bytes read from `path`, their sha256, and its entry names in order.
#[derive(Debug, Clone)]
pub struct Package {
    path: PathBuf,
    bytes: Vec<u8>,
    sha256: String,
    names: Vec<String>,
    guard: Guard,
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

impl Package {
    /// Opens the package at `path`, refusing one over `guard` before unpacking anything.
    pub fn open(path: &Path, guard: &Guard) -> Result<Package, OfficeError> {
        let size = std::fs::metadata(path).map_err(io)?.len();
        if size > guard.max_unpacked {
            return Err(OfficeError::TooLarge(format!("{size} bytes")));
        }
        let bytes = std::fs::read(path).map_err(io)?;
        Self::from_bytes(path, bytes, guard)
    }

    fn from_bytes(path: &Path, bytes: Vec<u8>, guard: &Guard) -> Result<Package, OfficeError> {
        let mut archive =
            ZipArchive::new(Cursor::new(&bytes)).map_err(|_| OfficeError::NotOffice)?;
        if archive.len() > guard.max_entries {
            return Err(OfficeError::TooLarge(format!("{} parts", archive.len())));
        }
        let mut names = Vec::with_capacity(archive.len());
        let mut unpacked = 0u64;
        for i in 0..archive.len() {
            let entry = archive.by_index_raw(i).map_err(corrupt)?;
            unpacked = unpacked.saturating_add(entry.size());
            names.push(entry.name().map_err(corrupt)?.into_owned());
        }
        if unpacked > guard.max_unpacked {
            return Err(OfficeError::TooLarge(format!("{unpacked} bytes unpacked")));
        }
        if !names.iter().any(|n| n == "[Content_Types].xml") {
            return Err(OfficeError::NotOffice);
        }
        Ok(Package {
            path: path.to_path_buf(),
            sha256: sha256_hex(&bytes),
            bytes,
            names,
            guard: *guard,
        })
    }

    /// The part names, in the package's own order.
    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.names.iter().map(String::as_str)
    }

    /// The sha256 of the bytes this package was read from.
    pub fn sha256(&self) -> &str {
        &self.sha256
    }

    /// Part `name`, unpacked; `None` when the package has none. A part over the guard's
    /// `max_part` is refused, whatever size its header claims.
    pub fn part(&self, name: &str) -> Result<Option<Vec<u8>>, OfficeError> {
        let mut archive = ZipArchive::new(Cursor::new(&self.bytes)).map_err(corrupt)?;
        let mut entry = match archive.by_name(name) {
            Ok(entry) => entry,
            Err(zip::result::ZipError::FileNotFound) => return Ok(None),
            Err(error) => return Err(corrupt(error)),
        };
        if entry.size() > self.guard.max_part {
            return Err(OfficeError::TooLarge(format!("part {name}")));
        }
        let mut out = Vec::new();
        (&mut entry)
            .take(self.guard.max_part + 1)
            .read_to_end(&mut out)
            .map_err(io)?;
        if out.len() as u64 > self.guard.max_part {
            return Err(OfficeError::TooLarge(format!("part {name}")));
        }
        Ok(Some(out))
    }

    /// Writes `changes` (part name to its new bytes; a name the package lacks adds that part)
    /// back to the file. Every other part is copied raw, so it stays byte-identical, compression
    /// included, and parts keep their order. Refused with [`OfficeError::Changed`] when the file
    /// no longer has [`Self::sha256`]. Atomic: a temp file beside it, then a rename. Returns the
    /// new file's sha256.
    pub fn write(&self, changes: &BTreeMap<String, Vec<u8>>) -> Result<String, OfficeError> {
        let on_disk = std::fs::read(&self.path).map_err(io)?;
        if sha256_hex(&on_disk) != self.sha256 {
            return Err(OfficeError::Changed);
        }
        let written = self.rebuilt(changes)?;
        // Re-open what was built, so a write never leaves a package this crate can't read.
        Self::from_bytes(&self.path, written.clone(), &self.guard)?;
        let dir = self.path.parent().unwrap_or(Path::new("."));
        let file_name = self
            .path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned());
        let temp = dir.join(format!(
            ".{}.cs-office-{}",
            file_name.unwrap_or_default(),
            std::process::id()
        ));
        let result = (|| {
            let mut file = std::fs::File::create(&temp)?;
            file.write_all(&written)?;
            file.sync_all()?;
            std::fs::rename(&temp, &self.path)
        })();
        if let Err(error) = result {
            let _ = std::fs::remove_file(&temp);
            return Err(io(error));
        }
        Ok(sha256_hex(&written))
    }

    /// The package's bytes with `changes` applied: changed parts deflated anew, every other part
    /// copied raw, new parts last.
    fn rebuilt(&self, changes: &BTreeMap<String, Vec<u8>>) -> Result<Vec<u8>, OfficeError> {
        let mut archive = ZipArchive::new(Cursor::new(&self.bytes)).map_err(corrupt)?;
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        let existing: BTreeSet<&str> = self.names().collect();
        for i in 0..archive.len() {
            let entry = archive.by_index_raw(i).map_err(corrupt)?;
            let name = entry.name().map_err(corrupt)?.into_owned();
            match changes.get(&name) {
                Some(bytes) => {
                    let mut options = SimpleFileOptions::default()
                        .compression_method(CompressionMethod::Deflated);
                    if let Some(when) = entry.last_modified() {
                        options = options.last_modified_time(when);
                    }
                    drop(entry);
                    writer.start_file(name, options).map_err(corrupt)?;
                    writer.write_all(bytes).map_err(io)?;
                }
                None => writer.raw_copy_file(entry).map_err(corrupt)?,
            }
        }
        for (name, bytes) in changes {
            if existing.contains(name.as_str()) {
                continue;
            }
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            writer.start_file(name.as_str(), options).map_err(corrupt)?;
            writer.write_all(bytes).map_err(io)?;
        }
        Ok(writer.finish().map_err(corrupt)?.into_inner())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A minimal Office package: `parts` in order, deflated, with `[Content_Types].xml` first.
    pub(crate) fn package_bytes(parts: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        let types: &[u8] = br#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#;
        for (name, bytes) in
            std::iter::once(("[Content_Types].xml", types)).chain(parts.iter().copied())
        {
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            writer.start_file(name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    fn raw_entries(bytes: &[u8]) -> Vec<(String, u32, Vec<u8>)> {
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        (0..archive.len())
            .map(|i| {
                let mut entry = archive.by_index_raw(i).unwrap();
                let mut raw = Vec::new();
                entry.read_to_end(&mut raw).unwrap();
                (entry.name().unwrap().into_owned(), entry.crc32(), raw)
            })
            .collect()
    }

    fn file_with(dir: &tempfile::TempDir, bytes: &[u8]) -> PathBuf {
        let path = dir.path().join("doc.docx");
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn opens_a_package_and_reads_its_parts() {
        let dir = tempfile::tempdir().unwrap();
        let path = file_with(
            &dir,
            &package_bytes(&[("word/document.xml", b"<w:document/>")]),
        );
        let pkg = Package::open(&path, &Guard::DEFAULT).unwrap();
        assert_eq!(
            pkg.names().collect::<Vec<_>>(),
            ["[Content_Types].xml", "word/document.xml"]
        );
        assert_eq!(
            pkg.part("word/document.xml").unwrap().unwrap(),
            b"<w:document/>"
        );
        assert_eq!(pkg.part("word/missing.xml").unwrap(), None);
        assert_eq!(pkg.sha256().len(), 64);
    }

    #[test]
    fn a_write_changes_only_its_parts_and_copies_every_other_part_raw() {
        let dir = tempfile::tempdir().unwrap();
        let before = package_bytes(&[
            ("word/document.xml", b"<w:document>old</w:document>"),
            ("word/styles.xml", b"<w:styles>keep</w:styles>"),
            ("docProps/core.xml", b"<cp:coreProperties/>"),
        ]);
        let path = file_with(&dir, &before);
        let pkg = Package::open(&path, &Guard::DEFAULT).unwrap();
        let changes = BTreeMap::from([(
            "word/document.xml".to_string(),
            b"<w:document>new</w:document>".to_vec(),
        )]);
        let sha = pkg.write(&changes).unwrap();
        let after = std::fs::read(&path).unwrap();
        assert_eq!(sha, sha256_hex(&after));
        let (old, new) = (raw_entries(&before), raw_entries(&after));
        assert_eq!(
            old.iter().map(|e| &e.0).collect::<Vec<_>>(),
            new.iter().map(|e| &e.0).collect::<Vec<_>>(),
            "parts keep their order"
        );
        for (o, n) in old.iter().zip(&new) {
            if o.0 == "word/document.xml" {
                assert_ne!(o.2, n.2);
            } else {
                assert_eq!(o, n, "{} is byte-identical", o.0);
            }
        }
        let reopened = Package::open(&path, &Guard::DEFAULT).unwrap();
        assert_eq!(
            reopened.part("word/document.xml").unwrap().unwrap(),
            b"<w:document>new</w:document>"
        );
    }

    #[test]
    fn a_new_part_is_added_last() {
        let dir = tempfile::tempdir().unwrap();
        let path = file_with(
            &dir,
            &package_bytes(&[("word/document.xml", b"<w:document/>")]),
        );
        let pkg = Package::open(&path, &Guard::DEFAULT).unwrap();
        pkg.write(&BTreeMap::from([(
            "word/comments.xml".to_string(),
            b"<w:comments/>".to_vec(),
        )]))
        .unwrap();
        let reopened = Package::open(&path, &Guard::DEFAULT).unwrap();
        assert_eq!(reopened.names().last(), Some("word/comments.xml"));
    }

    #[test]
    fn a_write_is_refused_when_the_file_changed_since_it_was_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = file_with(
            &dir,
            &package_bytes(&[("word/document.xml", b"<w:document/>")]),
        );
        let pkg = Package::open(&path, &Guard::DEFAULT).unwrap();
        let theirs = package_bytes(&[("word/document.xml", b"<w:document>theirs</w:document>")]);
        std::fs::write(&path, &theirs).unwrap();
        let mine = BTreeMap::from([("word/document.xml".to_string(), b"mine".to_vec())]);
        assert_eq!(pkg.write(&mine), Err(OfficeError::Changed));
        assert_eq!(std::fs::read(&path).unwrap(), theirs, "their change stays");
    }

    #[test]
    fn not_office_files_and_oversized_packages_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let text = file_with(&dir, b"just text");
        assert_eq!(
            Package::open(&text, &Guard::DEFAULT).unwrap_err(),
            OfficeError::NotOffice
        );

        let mut plain = ZipWriter::new(Cursor::new(Vec::new()));
        plain
            .start_file("a.txt", SimpleFileOptions::default())
            .unwrap();
        plain.write_all(b"a").unwrap();
        let zip_only = file_with(&dir, &plain.finish().unwrap().into_inner());
        assert_eq!(
            Package::open(&zip_only, &Guard::DEFAULT).unwrap_err(),
            OfficeError::NotOffice
        );

        let big = vec![b'x'; 4096];
        let path = file_with(
            &dir,
            &package_bytes(&[("word/document.xml", &big), ("a.xml", b"a")]),
        );
        let tight = Guard {
            max_entries: 2,
            ..Guard::DEFAULT
        };
        assert!(matches!(
            Package::open(&path, &tight),
            Err(OfficeError::TooLarge(_))
        ));
        let small = Guard {
            max_unpacked: 1024,
            ..Guard::DEFAULT
        };
        assert!(matches!(
            Package::open(&path, &small),
            Err(OfficeError::TooLarge(_))
        ));
        let part = Guard {
            max_part: 1024,
            ..Guard::DEFAULT
        };
        let pkg = Package::open(&path, &part).unwrap();
        assert!(matches!(
            pkg.part("word/document.xml"),
            Err(OfficeError::TooLarge(_))
        ));
    }
}
