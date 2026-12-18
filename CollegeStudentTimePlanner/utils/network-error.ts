// Classify errors without echoing raw request details, login codes or headers.
export function networkErrorMessage(error: WechatMiniprogram.GeneralCallbackResult): string {
  const message = (error.errMsg || '').toLowerCase()
  if (message.includes('url not in domain list') || message.includes('not in domain') ||
      message.includes('合法域名')) {
    return '请求被微信域名校验拦截，请检查开发调试设置或配置 HTTPS 合法域名'
  }
  if (message.includes('timeout') || message.includes('timed out')) {
    return '连接后端超时，请检查网络或穿透服务后重试'
  }
  if (message.includes('ssl') || message.includes('tls') || message.includes('certificate')) {
    return '后端 HTTPS 连接失败，请检查证书和接口协议'
  }
  return '无法连接后端，请检查网络和接口地址'
}
