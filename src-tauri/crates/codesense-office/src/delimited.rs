// SPDX-License-Identifier: MIT
//! Delimited text tables (`.csv`, `.tsv`), read and written as rows of cells (RFC 4180): fields
//! may be quoted, a quote inside one is doubled, and a quoted field may hold the delimiter and
//! line breaks. Writing quotes only the fields that need it, and keeps the file's line ending.

use std::collections::BTreeMap;

/// The delimiter a file's name implies: a tab for `.tsv`, else a comma.
pub fn delimiter_for(path: &str) -> char {
    if path.to_ascii_lowercase().ends_with(".tsv") {
        '\t'
    } else {
        ','
    }
}

/// A table's rows. A trailing line break ends the last row rather than adding an empty one.
pub fn parse(text: &str, delimiter: char) -> Vec<Vec<String>> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            match c {
                '"' if chars.peek() == Some(&'"') => {
                    field.push('"');
                    chars.next();
                }
                '"' => quoted = false,
                _ => field.push(c),
            }
            continue;
        }
        match c {
            '"' if field.is_empty() => quoted = true,
            c if c == delimiter => row.push(std::mem::take(&mut field)),
            '\r' if chars.peek() == Some(&'\n') => {}
            '\n' | '\r' => {
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
            }
            _ => field.push(c),
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    rows
}

/// The line ending `text` uses: `\r\n` when its first line break is one, else `\n`.
pub fn line_ending(text: &str) -> &'static str {
    match text.find('\n') {
        Some(i) if i > 0 && text.as_bytes()[i - 1] == b'\r' => "\r\n",
        _ => "\n",
    }
}

/// The table as text, each row ended by `eol`. A field is quoted only when it holds the
/// delimiter, a quote, a line break, or space at either end.
pub fn write(rows: &[Vec<String>], delimiter: char, eol: &str) -> String {
    let mut out = String::new();
    for row in rows {
        for (i, field) in row.iter().enumerate() {
            if i > 0 {
                out.push(delimiter);
            }
            let quote = field.contains(delimiter)
                || field.contains('"')
                || field.contains('\n')
                || field.contains('\r')
                || field.starts_with(' ')
                || field.ends_with(' ');
            if quote {
                out.push('"');
                out.push_str(&field.replace('"', "\"\""));
                out.push('"');
            } else {
                out.push_str(field);
            }
        }
        out.push_str(eol);
    }
    out
}

/// The cells `rows` holds once `set` has put a value at each of `at` (0-based row, col): a row
/// grows to the furthest column set in it, so a few far cells can make a very large table.
pub fn grown_cells(rows: &[Vec<String>], at: impl IntoIterator<Item = (usize, usize)>) -> usize {
    let len = |row: usize| rows.get(row).map_or(0, Vec::len);
    let mut widths = BTreeMap::new();
    for (row, col) in at {
        let width = widths.entry(row).or_insert_with(|| len(row));
        *width = (*width).max(col + 1);
    }
    let now: usize = rows.iter().map(Vec::len).sum();
    now + widths
        .iter()
        .map(|(row, width)| width - len(*row))
        .sum::<usize>()
}

/// `rows` with `value` at 0-based `row`, `col`, growing the table as needed (new cells empty).
pub fn set(rows: &mut Vec<Vec<String>>, row: usize, col: usize, value: String) {
    if rows.len() <= row {
        rows.resize_with(row + 1, Vec::new);
    }
    let cells = &mut rows[row];
    if cells.len() <= col {
        cells.resize(col + 1, String::new());
    }
    cells[col] = value;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_quotes_delimiters_and_line_breaks() {
        let text = "\u{feff}name,note\r\n\"Smith, J\",\"said \"\"hi\"\"\nthen left\"\r\nlast,\r\n";
        assert_eq!(
            parse(text, ','),
            vec![
                vec!["name", "note"],
                vec!["Smith, J", "said \"hi\"\nthen left"],
                vec!["last", ""],
            ]
        );
        assert_eq!(
            parse("a\tb\nc\td", '\t'),
            vec![vec!["a", "b"], vec!["c", "d"]]
        );
        assert!(parse("", ',').is_empty());
    }

    #[test]
    fn writes_back_what_it_read() {
        let text = "name,note\r\n\"Smith, J\",\"said \"\"hi\"\"\"\r\nplain,\" padded \"\r\n";
        let rows = parse(text, ',');
        assert_eq!(write(&rows, ',', line_ending(text)), text);
        assert_eq!(line_ending("a\nb"), "\n");
    }

    #[test]
    fn set_grows_the_table() {
        let mut rows = parse("a,b\n", ',');
        set(&mut rows, 2, 3, "x".into());
        assert_eq!(write(&rows, ',', "\n"), "a,b\n\n,,,x\n");
        assert_eq!(delimiter_for("/t/Data.TSV"), '\t');
        assert_eq!(delimiter_for("/t/data.csv"), ',');
    }

    #[test]
    fn a_far_cell_grows_its_row_to_reach_it() {
        let rows = parse("a,b\nc\n", ',');
        assert_eq!(grown_cells(&rows, []), 3);
        // Row 2 grows from 1 cell to 5, and a new row 4 holds 3; row 3 is new and empty.
        assert_eq!(grown_cells(&rows, [(1, 4), (3, 2), (0, 0)]), 2 + 5 + 3);
        // 100 cells in the last column of 100 rows: 1.6 million cells.
        assert_eq!(grown_cells(&[], (0..100).map(|r| (r, 16_383))), 1_638_400);
    }
}
