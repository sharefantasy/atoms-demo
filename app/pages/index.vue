<script setup lang="ts">
// 首页（S1）：居中的输入卡片 + 三个示例 + 最近的项目。第一句话创建项目并进入工作区（UC-01、UC-02）。
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { Mode, ProjectSummary } from '#shared/types/platform'
import { useI18n } from '~/composables/useI18n'
import { useModelStatus } from '~/composables/useModelStatus'
import { useProjectActions } from '~/composables/useProjectActions'
import { apiErrorText, apiFetch } from '~/composables/useApiError'
import { useTimeText } from '~/composables/useTimeText'

const { t, lang } = useI18n()
const { status } = useModelStatus()
const actions = useProjectActions('') // 只有 create 用得上；不带项目 id
const timeOf = useTimeText()

// 字数上限来自服务端的环境变量，浏览器拿不到就按默认 2000（limits §2）
const MAX_CHARS = 2000

const text = ref('')
const mode = ref<Mode>('build')
const sending = ref(false)
const sendError = ref<string | null>(null)
const ta = ref<HTMLTextAreaElement | null>(null)

// 示例：三个文字按钮，点击填入输入框并聚焦，不自动发送（§3.3）
const examples = ref<string[]>([])
const examplesLoading = ref(false)
const examplesError = ref<string | null>(null)

async function loadExamples(): Promise<void> {
  examplesLoading.value = true
  examplesError.value = null
  try {
    const body = await apiFetch<{ examples: string[] }>(`/api/examples?lang=${encodeURIComponent(lang.value)}`)
    examples.value = body.examples
  } catch (err) {
    examplesError.value = apiErrorText(err, t)
  } finally {
    examplesLoading.value = false
  }
}

function fillExample(example: string): void {
  text.value = example
  sendError.value = null
  nextTick(() => {
    const el = ta.value
    if (el) {
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    }
  })
}

function submit(): void {
  const value = text.value.trim()
  if (!value || sending.value) return
  if (value.length > MAX_CHARS) {
    sendError.value = t('home.charLimit')
    return
  }
  sending.value = true
  sendError.value = null
  actions
    .create(value, mode.value)
    .then((id) => navigateTo(`/p/${id}`))
    .catch((err: unknown) => {
      // 原位说明，输入内容保留（§7.3）
      sendError.value = apiErrorText(err, t)
    })
    .finally(() => {
      sending.value = false
    })
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    submit()
  }
}

// 最近的项目：按最近更新在前；加载中是静止骨架，空与出错各有原样说明（§3.4）
const projects = ref<ProjectSummary[]>([])
const projectsLoading = ref(true)
const projectsError = ref<string | null>(null)

async function loadProjects(): Promise<void> {
  projectsLoading.value = true
  projectsError.value = null
  try {
    const body = await apiFetch<{ projects: ProjectSummary[] }>('/api/projects')
    projects.value = body.projects
  } catch (err) {
    projectsError.value = apiErrorText(err, t)
  } finally {
    projectsLoading.value = false
  }
}

// 模型状态一到手（且语言定了）就取示例；换语言后示例跟着换
watch(
  () => status.value.status,
  (state) => {
    if (state !== 'checking') loadExamples()
  },
  { immediate: true },
)
watch(lang, () => {
  if (status.value.status !== 'checking') loadExamples()
})

onMounted(loadProjects)

const demoReason = computed(() => (status.value.status === 'demo' ? status.value.reason : null))
const canSend = computed(() => text.value.trim().length > 0 && !sending.value)

const modeLabel: Record<Mode, string> = { build: 'Build', plan: 'Plan', race: 'Race' }
</script>

<template>
  <div class="flex h-dvh flex-col overflow-y-auto bg-default text-default">
    <ShellAppHeader>
      <span class="inline-flex items-center gap-2 font-semibold">
        <UIcon name="i-lucide-sparkles" class="size-4 text-primary" />
        {{ 'Atoms Demo' }}
      </span>
      <template #right>
        <ShellModelStatusLine />
        <ShellLangToggle />
      </template>
    </ShellAppHeader>

    <main class="mx-auto w-full max-w-3xl px-4 pb-16 pt-16 max-lg:py-8">
      <div class="flex flex-col gap-6">
        <ShellDemoBanner v-if="demoReason" :reason="demoReason" />

        <div class="text-center">
          <h1 class="text-xl font-semibold text-highlighted">{{ t('home.title') }}</h1>
          <p class="mt-1 text-sm text-muted">{{ t('home.subtitle') }}</p>
        </div>

        <!-- 输入卡片 -->
        <div class="flex flex-col gap-2 rounded-xl border border-edge bg-elevated p-3">
          <textarea
            ref="ta"
            v-model="text"
            rows="3"
            :maxlength="MAX_CHARS"
            :placeholder="t('home.placeholder')"
            class="min-h-[72px] w-full resize-none bg-transparent text-base leading-6 text-default outline-none placeholder:text-muted"
            @keydown="onKeydown"
          />
          <p v-if="text.length >= MAX_CHARS" class="text-xs text-error">{{ t('home.charLimit') }}</p>
          <p v-if="sendError" class="text-sm text-error" role="alert">{{ sendError }}</p>
          <div class="flex items-center gap-2">
            <ShellModeToggle v-model="mode" />
            <span class="grow" />
            <UButton
              color="primary"
              size="lg"
              icon="i-lucide-arrow-up"
              :label="t('home.send')"
              :disabled="!canSend"
              class="max-lg:min-h-11"
              @click="submit"
            />
          </div>
        </div>

        <!-- 示例行 -->
        <div class="flex flex-wrap items-center gap-4 text-sm">
          <span class="text-muted">{{ t('home.tryExamples') }}</span>
          <template v-if="examplesLoading">
            <span class="h-5 w-24 rounded-sm bg-elevated" />
            <span class="h-5 w-28 rounded-sm bg-elevated" />
            <span class="h-5 w-24 rounded-sm bg-elevated" />
          </template>
          <template v-else-if="examplesError">
            <span class="text-error">{{ examplesError }}</span>
            <UButton variant="outline" color="neutral" size="sm" :label="t('home.retry')" @click="loadExamples" />
          </template>
          <template v-else>
            <UButton
              v-for="example in examples"
              :key="example"
              variant="ghost"
              color="neutral"
              size="sm"
              class="px-0 font-medium text-default"
              :label="example"
              @click="fillExample(example)"
            />
          </template>
        </div>

        <!-- 最近的项目 -->
        <section>
          <h2 class="mb-3 text-sm font-semibold">{{ t('home.recent') }}</h2>
          <div v-if="projectsLoading" class="grid grid-cols-2 gap-4 lg:grid-cols-4" aria-hidden="true">
            <span v-for="i in 4" :key="i" class="h-[88px] rounded-lg bg-elevated" />
          </div>
          <div v-else-if="projectsError" class="flex items-center gap-3 rounded-lg bg-elevated p-3 text-sm">
            <UIcon name="i-lucide-triangle-alert" class="size-4 shrink-0 text-error" />
            <span>{{ projectsError }}</span>
            <UButton variant="outline" color="neutral" size="sm" :label="t('home.retry')" @click="loadProjects" />
          </div>
          <p v-else-if="projects.length === 0" class="text-sm text-muted">{{ t('home.recentEmpty') }}</p>
          <div v-else class="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <NuxtLink
              v-for="project in projects"
              :key="project.id"
              :to="`/p/${project.id}`"
              class="flex min-h-[88px] flex-col gap-1 rounded-lg border border-border bg-elevated p-3 transition-colors hover:border-edge"
            >
              <span class="flex flex-wrap items-center gap-1.5">
                <UBadge v-if="project.preset" variant="outline" size="sm" color="warning">
                  {{ t('shell.preset') }}
                </UBadge>
                <UBadge variant="outline" size="sm" color="neutral">{{ modeLabel[project.mode] }}</UBadge>
              </span>
              <span class="truncate text-sm font-semibold">{{ project.name }}</span>
              <span class="text-xs text-muted tabular-nums">
                {{ project.currentVersionNumber !== null ? `Version ${project.currentVersionNumber}` : '' }}
              </span>
              <span class="mt-auto text-xs text-muted">{{ timeOf(project.updatedAt) }}</span>
            </NuxtLink>
          </div>
        </section>
      </div>
    </main>
  </div>
</template>
