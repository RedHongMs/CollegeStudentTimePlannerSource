import type { ActivityEvent } from './events'
import { generateEventIds, loadEvents, LOCAL_EVENT_SCOPE, restoreLocalEvents, shanghaiParts, timestampMillis, validateEventList } from './events'
import type { ExcelEvent } from './excel-import'
import { readExcelBackup } from './excel-import'

const BACKUP_FORMAT = 'time-planner-activity-backup'
const BACKUP_VERSION = 1
const MAX_BACKUP_BYTES = 2 * 1024 * 1024
type BackupFile = { format: 'json'; data: string } | { format: 'xlsx'; data: ArrayBuffer }
export type BackupFormat = BackupFile['format']

export function createBackup(events: ActivityEvent[], now = Date.now()): string {
  return JSON.stringify({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date(now).toISOString(),
    events
  }, null, 2)
}

function parseJsonBackup(text: string): ActivityEvent[] {
  let backup: { format?: unknown; version?: unknown; exportedAt?: unknown; events?: unknown } | null
  try { backup = JSON.parse(text.replace(/^\uFEFF/, '')) } catch {
    throw new Error('无法读取 JSON，请选择有效的作息备份文件。')
  }
  if (backup?.format !== BACKUP_FORMAT || backup.version !== BACKUP_VERSION) {
    throw new Error('备份格式或版本不受支持。')
  }
  try {
    timestampMillis(backup.exportedAt)
    validateEventList(backup.events)
  } catch {
    throw new Error('备份包含无效的记录、重复 ID 或多个正在计时的活动。')
  }

  return backup.events
}

function planMerge<T extends ExcelEvent>(events: T[], keyOf: (event: T | ActivityEvent) => string) {
  const original = loadEvents(LOCAL_EVENT_SCOPE)
  const existing = new Set(original.map(keyOf))
  let hasActiveTimer = original.some(event => event.status === 'in_progress')
  const additions: T[] = []
  let duplicates = 0
  let timerConflicts = 0
  let earliest = Infinity
  let latest = -Infinity
  for (const event of events) {
    const start = Date.parse(event.actual.startAt)
    earliest = Math.min(earliest, start)
    latest = Math.max(latest, event.actual.endAt ? Date.parse(event.actual.endAt) : start)
    const key = keyOf(event)
    if (existing.has(key)) {
      duplicates++
    } else if (event.status === 'in_progress' && hasActiveTimer) {
      timerConflicts++
    } else {
      additions.push(event)
      existing.add(key)
      if (event.status === 'in_progress') hasActiveTimer = true
    }
  }
  const dateRange = events.length
    ? shanghaiParts(earliest).date + ' 至 ' + shanghaiParts(latest).date
    : ''
  return { original, additions, duplicates, timerConflicts, dateRange, total: events.length }
}

export async function planRestore(file: BackupFile) {
  if (file.format === 'json') {
    return planMerge(parseJsonBackup(file.data), event => event.eventId)
  }

  const plan = planMerge(readExcelBackup(file.data), event => JSON.stringify([
    event.title, event.category, Date.parse(event.actual.startAt),
    event.actual.endAt ? Date.parse(event.actual.endAt) : null,
    event.source, event.status, event.note || ''
  ]))
  const ids = await generateEventIds(plan.additions.length)
  const additions = plan.additions.map((event, index) => ({ ...event, eventId: ids[index] }))
  return { ...plan, additions }
}

function utf8Bytes(text: string): number {
  let bytes = 0
  for (const character of text) {
    const code = character.codePointAt(0)!
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4
  }
  return bytes
}

export async function shareBackup(events: ActivityEvent[]): Promise<boolean> {
  if (typeof wx.shareFileMessage !== 'function') throw new Error('请在微信真机上发送备份文件。')
  const now = Date.now()
  const data = createBackup(events, now)
  if (utf8Bytes(data) > MAX_BACKUP_BYTES) throw new Error('备份超过单次可恢复的 2 MiB 限制。')
  const filePath = wx.env.USER_DATA_PATH + '/time-planner-backup.json'
  const files = wx.getFileSystemManager()
  await new Promise<void>((resolve, reject) => files.writeFile({
    filePath,
    data,
    encoding: 'utf8',
    success: () => resolve(),
    fail: () => reject(new Error('无法写入备份文件，请检查本机存储空间。'))
  }))
  return new Promise((resolve, reject) => wx.shareFileMessage({
    filePath,
    fileName: '作息备份-' + shanghaiParts(now).date + '.json',
    success: () => resolve(true),
    fail: error => {
      if ((error.errMsg || '').toLowerCase().includes('cancel')) resolve(false)
      else reject(new Error('无法发送备份文件，请在微信真机上重试。'))
    }
  }))
}

async function chooseBackup(format: BackupFormat): Promise<BackupFile | null> {
  const file = await new Promise<WechatMiniprogram.ChooseFile | null>((resolve, reject) => wx.chooseMessageFile({
    count: 1,
    type: 'file',
    extension: [format],
    success: result => resolve(result.tempFiles[0] ?? null),
    fail: error => {
      if ((error.errMsg || '').toLowerCase().includes('cancel')) resolve(null)
      else reject(new Error('无法选择备份文件，请在微信聊天中确认文件仍可访问。'))
    }
  }))
  if (!file) return null
  if (file.size > MAX_BACKUP_BYTES) throw new Error('备份文件超过 2 MiB。')
  const extension = file.name.toLowerCase().split('.').pop()
  if (extension !== format) throw new Error(format === 'xlsx' ? '请选择 .xlsx 文件。' : '请选择 .json 文件。')
  return new Promise((resolve, reject) => wx.getFileSystemManager().readFile({
    filePath: file.path,
    ...(extension === 'json' ? { encoding: 'utf8' } : {}),
    success: result => {
      if (extension === 'json' && typeof result.data === 'string') {
        if (utf8Bytes(result.data) > MAX_BACKUP_BYTES) reject(new Error('备份文件超过 2 MiB。'))
        else resolve({ format: 'json', data: result.data })
      } else if (extension === 'xlsx' && result.data instanceof ArrayBuffer) {
        if (result.data.byteLength > MAX_BACKUP_BYTES) reject(new Error('备份文件超过 2 MiB。'))
        else resolve({ format: 'xlsx', data: result.data })
      } else {
        reject(new Error('读取备份文件失败。'))
      }
    },
    fail: () => reject(new Error('读取备份文件失败。'))
  }))
}

export async function importBackupFromChat(format: BackupFormat): Promise<number> {
  const file = await chooseBackup(format)
  if (!file) return 0
  const plan = await planRestore(file)
  const count = plan.additions.length
  const content = [
    (format === 'xlsx' ? 'Excel 中有 ' : '备份中有 ') + plan.total + ' 条记录。',
    plan.dateRange && '记录日期：' + plan.dateRange + '（北京时间）。',
    '新增 ' + count + ' 条，跳过重复记录 ' + plan.duplicates + ' 条。',
    plan.timerConflicts ? '另跳过 ' + plan.timerConflicts + ' 条冲突的计时，只保留一个活动计时。' : ''
  ].filter(Boolean).join('\n')
  const confirmed = await new Promise<boolean>(resolve => wx.showModal({
    title: format === 'xlsx' ? 'Excel 导入预览' : '恢复预览',
    content,
    showCancel: count > 0,
    confirmText: count ? '导入' : '知道了',
    success: result => resolve(result.confirm),
    fail: () => resolve(false)
  }))
  if (!confirmed || !count) return 0

  restoreLocalEvents(plan.original, plan.additions)
  return count
}
