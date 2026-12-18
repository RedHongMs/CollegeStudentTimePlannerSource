import type { ActivityEvent } from './events'
import type { PrivacyConsent } from './privacy-notice'
import { networkErrorMessage } from './network-error'

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MAX_EXPORT_RECORDS = 5000

export const EXCEL_EXPORT_PURPOSE = 'excel_export'

export function requestExcel(baseUrl: string, events: ActivityEvent[], consent: PrivacyConsent): Promise<ArrayBuffer> {
  if (consent.purpose !== EXCEL_EXPORT_PURPOSE || consent.accepted !== true || !consent.version) {
    return Promise.reject(new Error('请先阅读并同意 Excel 导出数据说明。'))
  }
  if (events.length > MAX_EXPORT_RECORDS) {
    return Promise.reject(new Error('单次最多导出 5000 条记录。'))
  }

  return new Promise((resolve, reject) => {
    wx.request<ArrayBuffer>({
      url: baseUrl + '/api/events/export',
      method: 'POST',
      header: { 'content-type': 'application/json', accept: XLSX_TYPE },
      data: { events, consent },
      responseType: 'arraybuffer',
      timeout: 30000,
      success: ({ statusCode, data, header }) => {
        if (statusCode === 409) {
          reject(new Error('数据说明已更新，请重新阅读并确认后再导出。'))
          return
        }
        if (statusCode === 413) {
          reject(new Error('记录超过单次导出的大小限制（2 MiB）。'))
          return
        }
        if (statusCode !== 200) {
          reject(new Error(statusCode === 400 ? '后端未能读取本次导出的记录。' : '导出服务暂不可用，请稍后重试。'))
          return
        }
        const contentTypeKey = Object.keys(header || {}).find(key => key.toLowerCase() === 'content-type')
        const contentType = contentTypeKey ? String(header[contentTypeKey]).split(';')[0].trim().toLowerCase() : ''
        if (contentType !== XLSX_TYPE || !(data instanceof ArrayBuffer) || data.byteLength < 4) {
          reject(new Error('后端返回的内容不是 Excel 文件。'))
          return
        }
        const signature = new Uint8Array(data, 0, 4)
        if (signature[0] !== 0x50 || signature[1] !== 0x4b || signature[2] !== 3 || signature[3] !== 4) {
          reject(new Error('Excel 文件格式异常，请重新导出。'))
          return
        }
        resolve(data)
      },
      fail: error => reject(new Error(networkErrorMessage(error)))
    })
  })
}

export async function openExcel(data: ArrayBuffer): Promise<void> {
  const filePath = wx.env.USER_DATA_PATH + '/activity-records.xlsx'
  await new Promise<void>((resolve, reject) => {
    wx.getFileSystemManager().writeFile({
      filePath,
      data,
      success: () => resolve(),
      fail: () => reject(new Error('无法写入 Excel 文件，请检查本机存储空间。'))
    })
  })
  return new Promise<void>((resolve, reject) => {
    wx.openDocument({
      filePath,
      fileType: 'xlsx',
      showMenu: true,
      success: () => resolve(),
      fail: () => reject(new Error('无法打开 Excel 文件，请重试。'))
    })
  })
}
