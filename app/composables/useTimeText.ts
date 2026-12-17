// 相对时间的一段话：刚刚 / N 分钟前，更早的按本地格式给日期时间。
// 版本列表与首页的项目卡片共用（§7.2、§3.3）。
import { useI18n } from './useI18n'

export function useTimeText(): (iso: string) => string {
  const { t, lang } = useI18n()

  return (iso: string) => {
    const at = new Date(iso).getTime()
    if (Number.isNaN(at)) return ''
    const diff = Date.now() - at
    if (diff < 60_000) return t('shell.time.justNow')
    if (diff < 3_600_000) return t('shell.time.minutesAgo', { n: Math.floor(diff / 60_000) })
    return new Intl.DateTimeFormat(lang.value === 'zh' ? 'zh-CN' : 'en', { dateStyle: 'short', timeStyle: 'short' }).format(at)
  }
}
