import { utils, writeFile } from 'xlsx';

export function exportMatrix(matrix: {
  dates: string[];
  rows: { role: string; name: string; email: string; project: string; cells: Record<string, { status: string; report?: { summary_content: string } }> }[];
}, locale = 'zh-Hant') {
  const rows = [
    ['Role', 'Name', 'Email', 'Proj', ...matrix.dates],
    ...matrix.rows.map(({ role, name, email, project, cells }) => [
      role, name, email, project,
      ...matrix.dates.map(date => cells[date]?.status === 'submitted' ? cells[date].report?.summary_content ?? '' : ''),
    ]),
  ];
  const sheet = utils.aoa_to_sheet(rows);
  sheet['!cols'] = [18, 20, 32, 22, ...matrix.dates.map(() => 36)].map(wch => ({ wch }));
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, locale === 'en' ? 'Daily reports' : '日報矩陣');
  const name = locale === 'en' ? 'daily-reports' : '日報';
  writeFile(book, `${name}_${matrix.dates[0]}_${matrix.dates.at(-1)}.xlsx`, { compression: true });
}
