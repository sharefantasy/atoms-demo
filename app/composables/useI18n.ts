// 界面语言：中英两份字典，默认中文，偏好存 localStorage；不引入国际化库（ADR-0010）。
// 字典 = 壳（我的）+ 过程区（另一位代理的 stream 字典）。
import { computed, ref, watch, type Ref } from 'vue'
import type { Language } from '#shared/types/platform'
import zhShell from '~/i18n/zh/shell'
import enShell from '~/i18n/en/shell'
import zhStream from '~/i18n/zh/stream'
import enStream from '~/i18n/en/stream'

type Dict = Record<string, string>

const STORAGE_KEY = 'atoms.lang'

const dicts: Record<Language, Dict> = {
  zh: { ...zhShell, ...zhStream },
  en: { ...enShell, ...enStream },
}

const warned = new Set<string>()

function readStoredLang(): Language {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'zh'
  } catch {
    return 'zh'
  }
}

function applyLang(l: Language): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = l === 'zh' ? 'zh-CN' : 'en'
  }
}

// 语言是全局状态：所有组件共享一份，切换一次整页生效。
const lang: Ref<Language> = ref('zh')
let initialized = false

function interpolate(text: string, params?: Record<string, string | number>): string {
  if (!params) return text
  return text.replace(/\{(\w+)\}/g, (raw, name: string) => {
    const value = params[name]
    return value === undefined ? raw : String(value)
  })
}

watch(lang, applyLang)

export function useI18n(): {
  t: (key: string, params?: Record<string, string | number>) => string
  lang: Ref<Language>
  setLang: (l: Language) => void
} {
  if (!initialized) {
    initialized = true
    lang.value = readStoredLang()
    applyLang(lang.value)
  }

  function t(key: string, params?: Record<string, string | number>): string {
    const dict = dicts[lang.value]
    const text = dict[key]
    if (text === undefined) {
      // 缺键如实暴露：返回键名，开发环境提醒一次
      if (import.meta.dev && !warned.has(key)) {
        warned.add(key)
        console.warn(`[i18n] 缺少文案键：${key}`)
      }
      return key
    }
    return interpolate(text, params)
  }

  function setLang(l: Language): void {
    lang.value = l
    try {
      localStorage.setItem(STORAGE_KEY, l)
    } catch {
      // 存不了就不存：语言只在本次会话里保持
    }
  }

  return { t, lang: computed(() => lang.value), setLang }
}
