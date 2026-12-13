import type { SubmissionDTO } from '../db/submissions';

/** Prevents spreadsheet formula injection when exported CSVs are opened in Excel/Sheets. */
function neutralize(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

export function csvCell(value: string): string {
  const safe = neutralize(value);
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Collects every field name across rows, in first-seen order. */
export function collectColumns(rows: Iterable<Pick<SubmissionDTO, 'data'>>): string[] {
  const seen = new Set<string>();
  for (const row of rows) for (const key of Object.keys(row.data)) seen.add(key);
  return [...seen];
}

export function csvHeader(columns: string[]): string {
  return [...columns, 'submitted_at', 'id'].map(csvCell).join(',') + '\r\n';
}

export function csvRow(columns: string[], row: SubmissionDTO): string {
  const cells = columns.map((c) => row.data[c] ?? '');
  cells.push(new Date(row.createdAt).toISOString(), row.id);
  return cells.map(csvCell).join(',') + '\r\n';
}

export function toCsv(rows: SubmissionDTO[]): string {
  const columns = collectColumns(rows);
  return csvHeader(columns) + rows.map((r) => csvRow(columns, r)).join('');
}
