export interface InsertPlan {
  placeholders: string;
  values: unknown[];
}

export const buildInsertPlan = <TRow>(
  rows: TRow[],
  columns: Array<(row: TRow) => unknown>,
): InsertPlan => {
  if (rows.length === 0) {
    return { placeholders: '', values: [] };
  }

  const values: unknown[] = [];
  const placeholders = rows
    .map((row, rowIndex) => {
      const offset = rowIndex * columns.length;
      const rowValues = columns.map((column) => column(row));
      values.push(...rowValues);

      const rowParams = columns
        .map((_, columnIndex) => `$${offset + columnIndex + 1}`)
        .join(', ');

      return `(${rowParams})`;
    })
    .join(', ');

  return { placeholders, values };
};
