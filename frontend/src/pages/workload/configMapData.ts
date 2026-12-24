export interface ConfigMapEntry {
  key: string
  value: string
}

export function configMapEntries(data: Record<string, string> = {}): ConfigMapEntry[] {
  return Object.entries(data).map(([key, value]) => ({ key, value }))
}

// Only the quick-create field is line-oriented. Existing values are opaque strings.
export function configMapData(
  text = '',
  entries: ConfigMapEntry[] = [],
  binaryData: Record<string, string> = {},
): Record<string, string> {
  const result = new Map<string, string>()
  function add(key: string, value: string, where: string) {
    if (!key || key.length > 253 || !/^[-._a-zA-Z0-9]+$/.test(key) || key === '.' || key.startsWith('..')) {
      throw new Error(`${where}的键名无效，请使用字母、数字、点、下划线或短横线`)
    }
    if (result.has(key)) throw new Error(`${where}的键名「${key}」重复`)
    if (Object.prototype.hasOwnProperty.call(binaryData, key)) {
      throw new Error(`${where}的键名「${key}」已用于二进制数据`)
    }
    if (typeof value !== 'string') throw new Error(`${where}缺少配置值`)
    result.set(key, value)
  }

  const lines = text.split(/\r?\n/)
  if (lines[lines.length - 1] === '') lines.pop()
  lines.forEach((line, index) => {
    const separator = line.indexOf('=')
    if (separator < 0) throw new Error(`第 ${index + 1} 行缺少等号，多行内容请使用独立配置项`)
    add(line.slice(0, separator).trim(), line.slice(separator + 1), `第 ${index + 1} 行`)
  })
  entries.forEach(({ key, value }, index) => add(key, value, `第 ${index + 1} 个配置项`))
  return Object.fromEntries(result)
}
