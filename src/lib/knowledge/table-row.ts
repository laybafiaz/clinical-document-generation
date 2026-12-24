export function tableRowPassage(row: HTMLTableRowElement): string {
  const table = row.closest("table");
  if (!table) return row.textContent?.trim() || "";
  const rows = Array.from(table.rows),
    grid: HTMLTableCellElement[][] = [];
  rows.forEach((current, r) => {
    grid[r] ??= [];
    let col = 0;
    for (const cell of Array.from(current.cells)) {
      while (grid[r][col] !== undefined) col++;
      for (let y = 0; y < Math.max(1, cell.rowSpan); y++)
        for (let x = 0; x < Math.max(1, cell.colSpan); x++) {
          grid[r + y] ??= [];
          grid[r + y][col + x] = cell;
        }
      col += Math.max(1, cell.colSpan);
    }
  });
  return [...new Set(grid[rows.indexOf(row)] || [])]
    .map((cell) => (cell.textContent || "").trim())
    .join(" | ")
    .replace(/\s+/g, " ")
    .trim();
}

export function citationRowPassage(html: string, passage: string): string {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const normalize = (text: string) => text.replace(/\|/g, " ").replace(/\s+/g, " ").trim();
  const matches = [
    ...new Set(
      Array.from(parsed.querySelectorAll("tr"))
        .map(tableRowPassage)
        .filter((row) => normalize(row) === normalize(passage)),
    ),
  ];
  return matches.length === 1 ? matches[0] : passage;
}
