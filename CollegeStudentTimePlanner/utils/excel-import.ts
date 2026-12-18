import { read, utils } from './xlsx-runtime'
import type { ActivityEvent, EventCategory } from './events'
import { EVENT_CATEGORIES, timestampMillis } from './events'

const MAX_RECORDS = 5000
const HEADERS = ['标题', '类别', '开始时间', '结束时间', '时长（秒）', '记录方式', '状态', '备注']
export type ExcelEvent = Omit<ActivityEvent, 'eventId'>

const categories = new Map<string, EventCategory>(
  EVENT_CATEGORIES.map(category => [category.label, category.value])
)

function excelTimestamp(value: unknown): string {
  if (typeof value !== 'string') throw new Error('时间列须使用导出表中的带时区文本格式。')
  return new Date(timestampMillis(value.trim())).toISOString()
}

function readRecord(row: unknown[]): ExcelEvent {
  const [title, categoryLabel, start, end, , sourceLabel, statusLabel, note] = row
  const category = typeof categoryLabel === 'string' ? categories.get(categoryLabel.trim()) : undefined
  const source = sourceLabel === '手动填报' ? 'manual' : sourceLabel === '计时' ? 'timer' : undefined
  if (typeof title !== 'string' || !title.trim() || Array.from(title).length > 120 || !category || !source) {
    throw new Error('标题、类别或记录方式有误。')
  }
  if (typeof note !== 'string' || Array.from(note).length > 1000) throw new Error('备注格式有误。')
  const startAt = excelTimestamp(start)
  let endAt: string | null = null
  if (statusLabel === '已完成') {
    endAt = excelTimestamp(end)
    if (Date.parse(endAt) <= Date.parse(startAt)) throw new Error('结束时间须晚于开始时间。')
  } else if (statusLabel !== '进行中' || source !== 'timer' || end !== '') {
    throw new Error('记录状态和结束时间不匹配。')
  }
  const timestamp = endAt ?? startAt
  return {
    schemaVersion: 1, title, category, source,
    status: endAt ? 'completed' : 'in_progress', timeZone: 'Asia/Shanghai',
    actual: { mode: 'interval', startAt, endAt }, ...(note ? { note } : {}),
    createdAt: timestamp, updatedAt: timestamp
  }
}

export function readExcelBackup(data: ArrayBuffer): ExcelEvent[] {
  const bytes = new Uint8Array(data)
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 3 || bytes[3] !== 4) {
    throw new Error('请选择 .xlsx 格式的作息记录表。')
  }
  let sheet
  try {
    sheet = read(bytes, {
      type: 'array', sheets: '作息记录', sheetRows: MAX_RECORDS + 2, cellFormula: false
    }).Sheets['作息记录']
  } catch {
    throw new Error('无法读取 Excel 文件，请检查文件是否完整。')
  }
  if (!sheet?.['!ref']) throw new Error('Excel 中找不到「作息记录」工作表。')
  const lastRow = utils.decode_range(sheet['!fullref'] || sheet['!ref']).e.r
  if (lastRow > MAX_RECORDS) throw new Error('单次最多导入 5000 条 Excel 记录。')
  const rows = utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: '', range: {
    s: { r: 0, c: 0 }, e: { r: lastRow, c: HEADERS.length - 1 }
  } })
  if (!HEADERS.every((name, column) => rows[0]?.[column] === name)) {
    throw new Error('表头与本程序导出的「作息记录」表格不一致。')
  }
  const records: ExcelEvent[] = []
  for (let index = 1; index < rows.length; index++) {
    if (rows[index].every(value => value === '')) continue
    try {
      records.push(readRecord(rows[index]))
    } catch (error: unknown) {
      throw new Error('Excel 第 ' + (index + 1) + ' 行：' + (error instanceof Error ? error.message : '记录无效。'))
    }
  }
  return records
}
