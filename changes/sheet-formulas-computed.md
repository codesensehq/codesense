---
type: added
---

**Agents see computed spreadsheet values.** When an agent reads an Excel workbook, it now gets each formula's current value, worked out on the spot, with the formula alongside. That includes formulas copied down a column and formulas that refer to other sheets. When an agent writes cells, every formula that depends on them is recalculated, on any sheet, and the new values are saved into the file, so the next read is never stale and Excel opens the workbook already correct. A formula that uses a function CodeSense can't calculate yet is marked "unsupported" with the function's name, never shown with a guessed value. Very large workbooks (over a million cells) aren't calculated; their saved values are shown and marked as such.
