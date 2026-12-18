import { networkErrorMessage } from './network-error'

export interface PrivacyNotice {
  purpose: string
  version: string
  title: string
  thirdPartyHost?: string
  sections: { key: number; title: string; text: string }[]
}

export interface PrivacyConsent {
  purpose: string
  version: string
  accepted: true
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function fetchPrivacyNotice(baseUrl: string, purpose: string): Promise<PrivacyNotice> {
  return new Promise((resolve, reject) => {
    wx.request({
      url: baseUrl + '/api/privacy/notices',
      method: 'GET',
      timeout: 15000,
      success: ({ statusCode, data }) => {
        const notices = statusCode === 200 && object(data) && Array.isArray(data.notices) ? data.notices : []
        const notice = notices.find((item: unknown) => object(item) && item.purpose === purpose)
        if (!object(notice) || !nonempty(notice.version) || !nonempty(notice.title) ||
          !Array.isArray(notice.sections) || !notice.sections.length ||
          !notice.sections.every((section: unknown) => object(section) && nonempty(section.title) && nonempty(section.text))) {
          reject(new Error('无法读取当前用途的数据说明，请稍后重试。'))
          return
        }
        const sections = notice.sections.map(({ title, text }, key) => ({ key, title, text }))
        const thirdPartyHost = nonempty(notice.thirdPartyHost) ? (notice.thirdPartyHost as string).trim() : undefined
        resolve({ purpose, version: notice.version, title: notice.title, sections, ...(thirdPartyHost ? { thirdPartyHost } : {}) })
      },
      fail: error => reject(new Error(networkErrorMessage(error)))
    })
  })
}
