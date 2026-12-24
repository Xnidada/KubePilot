export function serviceTarget(value: number | string): number | string {
  const text = String(value ?? '').trim()
  if (/^\d+$/.test(text)) {
    const port = Number(text)
    if (port >= 1 && port <= 65535) return port
  } else if (text.length <= 15 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(text) && /[a-z]/.test(text)) {
    return text
  }
  throw new Error('请输入 1 到 65535 的端口号或有效的容器端口名称')
}
