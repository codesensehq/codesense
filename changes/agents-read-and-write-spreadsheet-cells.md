---
type: added
---

**Agents read and write spreadsheet cells.** Two new agent tools, `sheet_read` and `sheet_write`, work on Excel workbooks (`.xlsx`) and `.csv` / `.tsv` tables in a team's content. An agent reads a range such as `Sheet2!A1:D20`, with each formula's last value and the formula itself, and writes cells as numbers, text, true/false, formulas (`=SUM(B2:B9)`) or blanks. When it writes a workbook, only that sheet changes. Styles, other sheets and charts stay exactly as they were, and the workbook recalculates its formulas the next time it opens. If the file is open in a tile, the tile reloads and shows the cells the agent wrote, labelled as that agent's change. The tools refuse a write if the file changed in the meantime.
