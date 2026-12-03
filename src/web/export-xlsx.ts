import { utils, writeFile } from 'xlsx';

interface ExportMatrixInput {
  dates: string[];
  rows: { role: string; name: string; email: string; team?: string; project: string; cells: Record<string, { status: string; report?: { summary_content: string } }> }[];
}

function expandedRows(matrix: ExportMatrixInput) {
  return [
    ['Role', 'Name', 'Email', 'Team', 'Proj', ...matrix.dates],
    ...matrix.rows.map(({ role, name, email, team = '', project, cells }) => [
      role, name, email, team, project,
      ...matrix.dates.map(date => cells[date]?.status === 'submitted' ? cells[date].report?.summary_content ?? '' : ''),
    ]),
  ];
}

export function exportMatrix(matrix: ExportMatrixInput, locale = 'zh-Hant') {
  const rows = expandedRows(matrix);
  const sheet = utils.aoa_to_sheet(rows);
  sheet['!cols'] = [18, 20, 32, 24, 22, ...matrix.dates.map(() => 36)].map(wch => ({ wch }));
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, locale === 'en' ? 'Daily reports' : '日報矩陣');
  const name = locale === 'en' ? 'daily-reports' : '日報';
  writeFile(book, `${name}_${matrix.dates[0]}_${matrix.dates.at(-1)}.xlsx`, { compression: true });
}

function csvCell(value: string) {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function exportMatrixCsv(matrix: ExportMatrixInput, locale = 'zh-Hant') {
  const csv = expandedRows(matrix).map(row => row.map(cell => csvCell(String(cell ?? ''))).join(',')).join('\r\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const name = locale === 'en' ? 'daily-reports' : '日報';
  link.href = url;
  link.download = `${name}_${matrix.dates[0]}_${matrix.dates.at(-1)}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
