export function requestErrorMessage(detail: string): string {
  if (/domain|域名|url not in/i.test(detail)) {
    return "当前网络或微信环境限制访问地图服务，请切换网络或稍后重试";
  }
  if (/timeout|timed out/i.test(detail)) return "读取地图超时，请检查网络后重试";
  return "无法连接地图服务，请检查网络后重试";
}
