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

// 项目管理（ADR-0026）：归档进"已归档"分组；删除要确认；最近的项目可收起（记在本机）
const activeProjects = computed(() => projects.value.filter((p) => !p.archived))
const archivedProjects = computed(() => projects.value.filter((p) => p.archived))
const recentCollapsed = ref(false)
const archivedOpen = ref(false)
const deleting = ref<ProjectSummary | null>(null)
const manageBusy = ref(false)
const manageError = ref<string | null>(null)

function loadCollapsed(): void {
  try {
    recentCollapsed.value = localStorage.getItem('atoms.recentCollapsed') === '1'
  } catch {
    // 隐私模式下读不到，按展开处理
  }
}

function toggleCollapsed(): void {
  recentCollapsed.value = !recentCollapsed.value
  try {
    localStorage.setItem('atoms.recentCollapsed', recentCollapsed.value ? '1' : '0')
  } catch {
    // 写不进去就只对这一轮生效
  }
}

async function setArchived(project: ProjectSummary, archived: boolean): Promise<void> {
  if (manageBusy.value) return
  manageBusy.value = true
  manageError.value = null
  try {
    await apiFetch(`/api/projects/${project.id}/archive`, { method: 'POST', body: { archived } })
    await loadProjects()
  } catch (err) {
    manageError.value = apiErrorText(err, t)
  } finally {
    manageBusy.value = false
  }
}

function askDelete(project: ProjectSummary): void {
  manageError.value = null
  deleting.value = project
}

async function confirmDelete(): Promise<void> {
  const project = deleting.value
  if (!project || manageBusy.value) return
  manageBusy.value = true
  try {
    await apiFetch(`/api/projects/${project.id}`, { method: 'DELETE' })
    deleting.value = null
    await loadProjects()
  } catch (err) {
    manageError.value = apiErrorText(err, t)
  } finally {
    manageBusy.value = false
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

onMounted(() => {
  loadProjects()
  loadCollapsed()
})

const demoReason = computed(() => (status.value.status === 'demo' ? status.value.reason : null))
const canSend = computed(() => text.value.trim().length > 0 && !sending.value)

const modeLabel = computed<Record<Mode, string>>(() => ({
  build: t('home.modeLabelBuild'),
  plan: t('home.modeLabelPlan'),
  race: t('home.modeLabelRace'),
  'plan-race': t('home.modeLabelPlanRace'),
}))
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

        <!-- 最近的项目（ADR-0026）：可收起；卡片悬停或键盘聚焦时出现归档与删除；删除要确认；预置示例不参与管理 -->
        <section aria-labelledby="recent-heading">
          <div class="mb-3 flex items-center justify-between">
            <h2 id="recent-heading" class="text-sm font-semibold">{{ t('home.recent') }}</h2>
            <UButton
              variant="ghost"
              color="neutral"
              size="xs"
              :icon="recentCollapsed ? 'i-lucide-chevron-down' : 'i-lucide-chevron-up'"
              :label="recentCollapsed ? t('home.recentExpand') : t('home.recentCollapse')"
              data-test="recent-collapse"
              @click="toggleCollapsed"
            />
          </div>
          <div v-if="projectsLoading" class="grid grid-cols-2 gap-4 lg:grid-cols-4" aria-hidden="true">
            <span v-for="i in 4" :key="i" class="h-[88px] rounded-lg bg-elevated" />
          </div>
          <div v-else-if="projectsError" class="flex items-center gap-3 rounded-lg bg-elevated p-3 text-sm">
            <UIcon name="i-lucide-triangle-alert" class="size-4 shrink-0 text-error" />
            <span>{{ projectsError }}</span>
            <UButton variant="outline" color="neutral" size="sm" :label="t('home.retry')" @click="loadProjects" />
          </div>
          <p v-else-if="projects.length === 0" class="text-sm text-muted">{{ t('home.recentEmpty') }}</p>
          <template v-else>
            <div v-if="activeProjects.length > 0 && !recentCollapsed" class="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <!-- 卡片本体是带边框的盒子：内容区是链接，页脚行放时间与管理按钮（常规流内，不可能飘出边框） -->
              <div
                v-for="project in activeProjects"
                :key="project.id"
                class="group flex flex-col rounded-lg border border-border bg-elevated transition-colors hover:border-edge"
                data-test="project-card"
              >
                <NuxtLink :to="`/p/${project.id}`" class="flex flex-1 flex-col gap-1 p-3 pb-1">
                  <span class="flex flex-wrap items-center gap-1.5">
                    <UBadge v-if="project.preset" variant="outline" size="sm" color="warning">
                      {{ t('shell.preset') }}
                    </UBadge>
                    <UBadge variant="outline" size="sm" color="neutral">{{ modeLabel[project.mode] }}</UBadge>
                  </span>
                  <UTooltip v-if="project.name.length > 12" :text="project.name.slice(0, 150)" :delay-duration="200">
                    <span class="truncate text-sm font-semibold">{{ project.name }}</span>
                  </UTooltip>
                  <span v-else class="truncate text-sm font-semibold">{{ project.name }}</span>
                  <span class="text-xs text-muted tabular-nums">
                    {{ project.currentVersionNumber !== null ? `Version ${project.currentVersionNumber}` : '' }}
                  </span>
                </NuxtLink>
                <div class="flex min-h-9 items-center gap-1 px-2.5 pb-1.5">
                  <span class="mr-auto text-xs text-muted">{{ timeOf(project.updatedAt) }}</span>
                  <span
                    v-if="!project.preset"
                    class="flex gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
                  >
                    <UButton
                      icon="i-lucide-archive"
                      size="xs"
                      variant="ghost"
                      color="neutral"
                      :aria-label="t('home.archive')"
                      :disabled="manageBusy"
                      data-test="project-archive"
                      @click="setArchived(project, true)"
                    />
                    <UButton
                      icon="i-lucide-trash-2"
                      size="xs"
                      variant="ghost"
                      color="neutral"
                      class="hover:text-error"
                      :aria-label="t('home.delete')"
                      :disabled="manageBusy"
                      data-test="project-delete"
                      @click="askDelete(project)"
                    />
                  </span>
                </div>
              </div>
            </div>
            <div v-if="archivedProjects.length > 0" class="mt-4">
              <UButton
                variant="ghost"
                color="neutral"
                size="xs"
                :icon="archivedOpen ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
                :label="`${t('home.archivedSection')}（${archivedProjects.length}）`"
                data-test="archived-toggle"
                @click="archivedOpen = !archivedOpen"
              />
              <div v-if="archivedOpen" class="mt-3 grid grid-cols-2 gap-4 lg:grid-cols-4">
                <div
                  v-for="project in archivedProjects"
                  :key="project.id"
                  class="group flex flex-col rounded-lg border border-border bg-elevated transition-colors hover:border-edge"
                  data-test="project-card-archived"
                >
                  <NuxtLink :to="`/p/${project.id}`" class="flex flex-1 flex-col gap-1 p-3 pb-1">
                    <span class="flex flex-wrap items-center gap-1.5">
                      <UBadge v-if="project.preset" variant="outline" size="sm" color="warning">
                        {{ t('shell.preset') }}
                      </UBadge>
                      <UBadge variant="outline" size="sm" color="neutral">{{ modeLabel[project.mode] }}</UBadge>
                    </span>
                    <UTooltip v-if="project.name.length > 12" :text="project.name.slice(0, 150)" :delay-duration="200">
                      <span class="truncate text-sm font-semibold">{{ project.name }}</span>
                    </UTooltip>
                    <span v-else class="truncate text-sm font-semibold">{{ project.name }}</span>
                    <span class="text-xs text-muted tabular-nums">
                      {{ project.currentVersionNumber !== null ? `Version ${project.currentVersionNumber}` : '' }}
                    </span>
                  </NuxtLink>
                  <div class="flex min-h-9 items-center gap-1 px-2.5 pb-1.5">
                    <span class="mr-auto text-xs text-muted">{{ timeOf(project.updatedAt) }}</span>
                    <span
                      v-if="!project.preset"
                      class="flex gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
                    >
                      <UButton
                        icon="i-lucide-archive-restore"
                        size="xs"
                        variant="ghost"
                        color="neutral"
                        :aria-label="t('home.unarchive')"
                        :disabled="manageBusy"
                        data-test="project-unarchive"
                        @click="setArchived(project, false)"
                      />
                      <UButton
                        icon="i-lucide-trash-2"
                        size="xs"
                        variant="ghost"
                        color="neutral"
                        class="hover:text-error"
                        :aria-label="t('home.delete')"
                        :disabled="manageBusy"
                        data-test="project-delete"
                        @click="askDelete(project)"
                      />
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </template>
          <p v-if="manageError" class="mt-3 text-sm text-error" role="alert" data-test="manage-error">
            {{ manageError }}
          </p>
          <UModal
            :open="deleting !== null"
            :title="t('home.deleteTitle')"
            :description="t('home.deleteBody')"
            @update:open="(open: boolean) => { if (!open) deleting = null }"
          >
            <template #footer>
              <div class="flex justify-end gap-2">
                <UButton
                  variant="outline"
                  color="neutral"
                  :label="t('home.cancel')"
                  :disabled="manageBusy"
                  data-test="delete-cancel"
                  @click="deleting = null"
                />
                <UButton
                  color="error"
                  :label="t('home.deleteConfirm')"
                  :loading="manageBusy"
                  data-test="delete-confirm"
                  @click="confirmDelete"
                />
              </div>
            </template>
          </UModal>
        </section>
      </div>
    </main>
  </div>
</template>
