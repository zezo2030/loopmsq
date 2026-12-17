import { message } from 'antd'
import * as XLSX from 'xlsx'

type Cell = string | number | boolean | null | undefined
export type ReportCol<T> = { key: string; title: string; value: (r: T) => Cell; money?: boolean }
// One definition per table feeds the screen, the Excel sheets and the printed PDF.
export type ReportSection<T> = { key: string; title: string; cols: ReportCol<T>[]; rows: T[] }

export const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function cell<T>(c: ReportCol<T>, r: T) {
  const v = c.value(r)
  return c.money && typeof v === 'number' ? money(v) : v
}

export function exportExcel<T>(sections: ReportSection<T>[], name: string) {
  const wb = XLSX.utils.book_new()
  wb.Workbook = { Views: [{ RTL: true }] }
  sections.forEach((sec, i) => {
    const aoa = [sec.cols.map((c) => c.title), ...sec.rows.map((r) => sec.cols.map((c) => c.value(r) ?? ''))]
    const ws = XLSX.utils.aoa_to_sheet(aoa)
    ws['!cols'] = sec.cols.map((c) => ({ wch: c.key === 'id' ? 38 : 18 }))
    // Sheet names must be unique and at most 31 characters.
    const name = sec.title.slice(0, 31)
    XLSX.utils.book_append_sheet(wb, ws, wb.SheetNames.includes(name) ? `${name.slice(0, 27)} ${i + 1}` : name)
  })
  XLSX.writeFile(wb, `${name}.xlsx`)
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!)

/** Opens an Arabic RTL page with every table and the browser's print dialog (Save as PDF). */
export function printPdf<T>(sections: ReportSection<T>[], heading: string, popupBlocked: string) {
  const w = window.open('', '_blank')
  if (!w) return message.error(popupBlocked)
  const body = sections
    .map(
      (sec) => `<h2>${esc(sec.title)}</h2><table><thead><tr>${sec.cols.map((c) => `<th>${esc(c.title)}</th>`).join('')}</tr></thead>
      <tbody>${sec.rows.map((r) => `<tr>${sec.cols.map((c) => `<td>${esc(cell(c, r))}</td>`).join('')}</tr>`).join('')}</tbody></table>`,
    )
    .join('')
  w.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(heading)}</title>
    <style>body{font-family:Tahoma,Arial,sans-serif;font-size:11px;margin:16px}h1{font-size:18px}h2{font-size:14px;margin-top:20px}
    table{width:100%;border-collapse:collapse}th,td{border:1px solid #ccc;padding:4px 6px;text-align:right}th{background:#f3f4f6}
    tr{page-break-inside:avoid}@page{size:A4 landscape;margin:10mm}</style></head>
    <body><h1>${esc(heading)}</h1>${body}</body></html>`)
  w.document.close()
  w.focus()
  w.print()
}
