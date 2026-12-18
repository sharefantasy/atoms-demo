<script setup lang="ts">
// 工作区（S2 / S3 / S4 共用一个地址）：左侧过程、右侧预览；Plan 等待时右栏是计划面板，赛马时主区是 RaceView。
// 状态全部来自落库的项目（useProject 的 SSE），刷新、直开链接落回同一状态（不变量 7）。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Card, Mode, PlanCard, QuestionCard, SpecCard, Version } from '#shared/types/platform'
import { useI18n } from '~/composables/useI18n'
import { useModelStatus } from '~/composables/useModelStatus'
import { useProject } from '~/composables/useProject'
import { useProjectActions } from '~/composables/useProjectActions'
import { apiErrorText, apiFetch } from '~/composables/useApiError'
import { useArtifactUrl } from '~/composables/useArtifactUrl'
import { withBase } from '~/utils/withBase'

const route = useRoute()
const projectId = String(route.params.id)

const { t } = useI18n()
const { status } = useModelStatus()
const { project, cards, connected, loaded, refresh } = useProject(projectId)
const actions = useProjectActions(projectId)
const { artifact } = useArtifactUrl(projectId)

// 排队上限来自服务端的环境变量，浏览器按默认 5（limits §2）
const QUEUE_LIMIT = 5

// 首次进页用项目接口取一次全量：项目不存在时给出如实的错误说明
const loadError = ref<string | null>(null)
onMounted(() => {
  refresh().catch((err: unknown) => {
    loadError.value = apiErrorText(err, t)
  })
})

// 一秒一格的时钟：重试倒计时、等待模型秒数（§4.7）
const now = ref(Date.now())
const clock = setInterval(() => {
  now.value = Date.now()
}, 1000)
onBeforeUnmount(() => clearInterval(clock))

useHead(() => ({ title: project.value ? `${project.value.name} · Atoms Demo` : 'Atoms Demo' }))

// 对话流：不带 laneId 的卡片；赛马结束后，各一路留下的草稿卡片也进来（另一路的草稿在最后，只有看预览与丢弃，§6.4）
const mainCards = computed<Card[]>(() => cards.value.filter((card) => !card.laneId || (!race.value && card.kind === 'draft')))
const run = computed(() => project.value?.run ?? null)
const race = computed(() => project.value?.race ?? null)
const queue = computed(() => project.value?.queue ?? [])

const hasDemo = computed(() => {
  if (!project.value) return false
  return project.value.preset || mainCards.value.some((card) => 'source' in card && card.source === 'demo')
})
// 演示模式的原因只在模型确实是演示模式时写；项目里有演示内容但模型可用时，只说明内容来源（如实）
const demoReason = computed(() => (status.value.status === 'demo' ? status.value.reason : null))

// 顶栏的运行状态（§4.3、§6.3）
const raceStatus = computed(() => {
  const state = race.value
  if (!state) return null
  if (state.status === 'racing') return { text: t('shell.raceRacing'), spin: true }
  if (state.status === 'choosing') return { text: t('shell.raceChoosing'), spin: false }
  return { text: t('shell.raceNonePassed'), spin: false }
})

const runStatus = computed(() => {
  if (raceStatus.value) return raceStatus.value
  const state = run.value
  if (!state) return null
  if (state.waitingFor === 'question') return { text: t('shell.waitQuestion'), spin: false }
  if (state.waitingFor === 'approval') return { text: t('shell.waitApproval'), spin: false }
  const suffix = connected.value ? '' : ` · ${t('shell.reconnecting')}`
  return { text: state.activity + suffix, spin: true }
})

const isRunning = computed(() => run.value !== null || (race.value !== null && race.value.status === 'racing'))
// 等待用户（回答、批准）时不是"运行中"：停止不显示（§4.7 的状态矩阵）
const composerRunning = computed(() => run.value !== null && run.value.waitingFor !== 'question' && run.value.waitingFor !== 'approval')

// Plan 审批态（S3）：等待回答或等待批准时，右栏是只读的计划面板
const waitingForPlan = computed(() => {
  const waiting = run.value?.waitingFor
  return waiting === 'question' || waiting === 'approval'
})

const planCard = computed<PlanCard | null>(() => {
  const list = mainCards.value.filter((card): card is PlanCard => card.kind === 'plan')
  return list.at(-1) ?? null
})
const specCard = computed<SpecCard | null>(() => {
  const list = mainCards.value.filter((card): card is SpecCard => card.kind === 'spec')
  return list.at(-1) ?? null
})
const questionCard = computed<QuestionCard | null>(() => {
  const list = mainCards.value.filter((card): card is QuestionCard => card.kind === 'question')
  return list.at(-1) ?? null
})

// 当前版本与预览目标：当前版本（默认）/ 历史版本 / 草稿预览（§4.6）
const currentVersion = computed<Version | null>(() => {
  const projectValue = project.value
  if (!projectValue) return null
  return (
    projectValue.versions.find((version) => version.id === projectValue.currentVersionId) ??
    projectValue.versions.at(-1) ??
    null
  )
})

const previewMode = ref<'current' | 'history' | 'draft'>('current')
const historyVersion = ref<Version | null>(null)
const draftPreviewId = ref<string | null>(null)
const previewKey = ref(0)

const previewSrc = computed(() => {
  if (previewMode.value === 'draft' && draftPreviewId.value) return artifact(`d:${draftPreviewId.value}`)
  if (previewMode.value === 'history' && historyVersion.value) return artifact(historyVersion.value.artifactRef)
  if (currentVersion.value) return artifact(currentVersion.value.artifactRef)
  return ''
})

const previewDemo = computed(() => {
  if (previewMode.value === 'history' && historyVersion.value) return historyVersion.value.source === 'demo'
  return currentVersion.value?.source === 'demo'
})

function showVersion(version: Version): void {
  historyVersion.value = version
  draftPreviewId.value = null
  previewMode.value = 'history'
}

function backToCurrent(): void {
  previewMode.value = 'current'
  historyVersion.value = null
  draftPreviewId.value = null
}

function previewDraft(draftId: string): void {
  // 没有生成物的草稿没有可看的东西（§2 数据模型：artifactRef 为 null 时不可预览）
  const draft = project.value?.drafts.find((item) => item.id === draftId)
  if (!draft?.artifactRef) return
  draftPreviewId.value = draftId
  historyVersion.value = null
  previewMode.value = 'draft'
}

function reloadPreview(): void {
  previewKey.value += 1
}

const previewError = ref<string | null>(null)
function onPreviewError(message: string): void {
  previewError.value = message
}
watch(previewSrc, () => {
  previewError.value = null
})

// 输入卡片的禁用规则与原因（§4.5、§4.7）
const composerDisabled = computed(() => {
  if (loaded.value && !connected.value) return true
  const waiting = run.value?.waitingFor
  if (waiting === 'question' || waiting === 'approval') return true
  return queue.value.length >= QUEUE_LIMIT
})

const composerReason = computed<string | null>(() => {
  if (loaded.value && !connected.value) return t('shell.connectionLost')
  const waiting = run.value?.waitingFor
  if (waiting === 'question') return t('shell.waitQuestionFirst')
  if (waiting === 'approval') return t('shell.waitApprovalFirst')
  if (queue.value.length >= QUEUE_LIMIT) return t('shell.error.queueFull')
  return null
})

// 跟进消息发送失败：原因写在输入卡片里，原文放回输入框
const sendError = ref<string | null>(null)
const composerRef = ref<{ restore: (text: string) => void } | null>(null)
// 每轮可换的组合选项（ADR-0028）：同一页面会话里记住上一次的选择，跨轮不强制继承
const followMode = ref<Mode>('build')

async function onSend(text: string): Promise<void> {
  sendError.value = null
  try {
    await actions.send(text, followMode.value)
  } catch (err) {
    sendError.value = apiErrorText(err, t)
    composerRef.value?.restore(text)
  }
}

// 草稿卡片上"换个说法重新提"：把那句需求的原文放回输入框，改不改由用户定，不会自己发出去
function prefillComposer(text: string): void {
  composerRef.value?.restore(text)
}

async function onStop(): Promise<void> {
  // 立即生效，不等服务端确认；连接断开时也照点，失败不打扰
  try {
    await actions.stop()
  } catch {
    // 停止失败留给下一次重连后的状态
  }
}

// 版本恢复与导出（version-restore / export PRD）：确认后走平台操作，不经智能体流水线
const restoreBusy = computed(() => isRunning.value || queue.value.length > 0)
const restoreTarget = ref<Version | null>(null)
const restoreOpen = ref(false)
const restoring = ref(false)

function askRestore(version: Version): void {
  restoreTarget.value = version
  restoreOpen.value = true
}

async function confirmRestore(): Promise<void> {
  const version = restoreTarget.value
  if (!version || restoring.value) return
  restoring.value = true
  try {
    await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/restore`, {
      method: 'POST',
      body: { versionId: version.id },
    })
    restoreOpen.value = false
    previewMode.value = 'current'
    historyVersion.value = null
  } catch (err) {
    restoreOpen.value = false
    sendError.value = apiErrorText(err, t)
  } finally {
    restoring.value = false
  }
}

const exportTarget = ref<Version | null>(null)
const exportOpen = ref(false)

function askExport(version: Version): void {
  exportTarget.value = version
  exportOpen.value = true
}

function confirmExport(): void {
  const version = exportTarget.value
  exportOpen.value = false
  if (!version) return
  const url = withBase(`/api/projects/${encodeURIComponent(projectId)}/export?versionId=${encodeURIComponent(version.id)}`)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = ''
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

// 运行中叠加的等待说明：重试 / 等模型 / 排队 / 等浏览器验证（§4.7、limits §3）；恒为一行
const waitLine = computed<string | null>(() => {
  const state = run.value
  if (!state) return null
  if (state.retry) {
    const seconds = Math.max(0, Math.ceil((new Date(state.retry.nextAt).getTime() - now.value) / 1000))
    return t('shell.retry', { n: state.retry.attempt, max: state.retry.max, s: seconds })
  }
  if (state.modelWait) {
    const seconds = Math.max(0, Math.floor((now.value - new Date(state.modelWait.startedAt).getTime()) / 1000))
    return t('shell.modelWait', { s: seconds, max: state.modelWait.limitSeconds })
  }
  if (state.queuePosition !== null) return t('shell.queueWait', { n: state.queuePosition })
  // 行为层验证在浏览器里执行：页面关掉或切到后台会等不到结果，所以说清楚（ADR-0029）
  if (state.waitingFor === 'verification') return t('shell.verifyWait')
  return null
})

// 放大预览（赛马的放大事件；对话框关闭后原样）
const zoomOpen = ref(false)
const zoomArtifactRef = ref<string | null>(null)

function onZoom(laneId: string): void {
  const lane = race.value?.lanes.find((item) => item.id === laneId)
  if (!lane?.artifactRef) return
  zoomArtifactRef.value = lane.artifactRef
  zoomOpen.value = true
}

// 顶栏的模式徽标：最近一轮用的组合（ADR-0028），四种取值与首页、用户消息上的徽标是同一套文字，随界面语言变。
const MODE_LABEL: Record<Mode, string> = {
  build: 'home.modeLabelBuild',
  plan: 'home.modeLabelPlan',
  race: 'home.modeLabelRace',
  'plan-race': 'home.modeLabelPlanRace',
}
const modeLabel = computed(() => (project.value ? t(MODE_LABEL[project.value.mode]) : ''))
</script>

<template>
  <div class="flex h-dvh flex-col overflow-hidden bg-default text-default">
    <ShellAppHeader>
      <!-- 左：返回 · 项目名 · 模式徽标 -->
      <UButton variant="ghost" color="neutral" size="md" icon="i-lucide-chevron-left" :label="t('shell.home')" to="/" />
      <span v-if="project" class="max-w-[40%] truncate font-semibold">{{ project.name }}</span>
      <!-- 徽标不换行、不被挤成竖排；窄屏上只留模式徽标 -->
      <UBadge v-if="project" variant="outline" size="md" color="neutral" class="shrink-0 whitespace-nowrap">{{ modeLabel }}</UBadge>
      <UBadge v-if="project?.preset" variant="outline" size="md" color="warning" class="hidden shrink-0 whitespace-nowrap sm:inline-flex">{{ t('shell.preset') }}</UBadge>

      <!-- 中：运行状态（赛马进行中带停止）；窄屏挪到过程区，由各视图自己负责 -->
      <template v-if="runStatus" #center>
        <span
          class="inline-flex items-center gap-1.5 text-sm font-medium tabular-nums"
          :class="race?.status === 'nonePassed' ? 'text-error' : runStatus.spin ? 'text-info' : 'text-warning'"
          role="status"
          aria-live="polite"
        >
          <UIcon
            :name="runStatus.spin ? 'i-lucide-loader-circle' : 'i-lucide-circle'"
            class="size-4 shrink-0"
            :class="{ 'animate-spin': runStatus.spin }"
          />
          <span class="whitespace-nowrap">{{ runStatus.text }}</span>
        </span>
        <UButton
          v-if="race?.status === 'racing'"
          variant="outline"
          color="primary"
          size="sm"
          icon="i-lucide-square"
          :label="t('stream.composer.stop')"
          @click="onStop"
        />
      </template>

      <!-- 右：版本入口 · 语言 -->
      <template #right>
        <ShellVersionPopover
          :versions="project?.versions ?? []"
          :current-version-id="project?.currentVersionId ?? null"
          :busy="restoreBusy"
          @select="showVersion"
          @restore="askRestore"
          @export="askExport"
        />
        <ShellLangToggle />
      </template>
    </ShellAppHeader>

    <!-- 首次加载的静止骨架 -->
    <div v-if="!loaded && !loadError" class="flex min-h-0 grow flex-col gap-2 p-4" aria-hidden="true">
      <span class="h-16 rounded-lg bg-elevated" />
      <span class="h-24 rounded-lg bg-elevated" />
      <span class="h-16 rounded-lg bg-elevated" />
    </div>

    <!-- 项目不存在：如实的错误状态 -->
    <div v-else-if="loadError" class="flex grow flex-col items-center justify-center gap-3 p-4 text-center">
      <UIcon name="i-lucide-file-question" class="size-8 text-dimmed" />
      <p class="text-sm text-muted">{{ loadError }}</p>
      <UButton variant="outline" color="neutral" size="md" :label="t('shell.home')" to="/" />
    </div>

    <!-- 赛马态（S4）：主区整体换成 RaceView -->
    <template v-else-if="race && project">
      <div class="flex min-h-0 grow flex-col">
        <RaceView :project-id="projectId" :race="race" :cards="cards" :language="project.language" @stop="onStop" @zoom="onZoom" />
      </div>
      <OverlaysZoomPreviewModal v-model:open="zoomOpen" :project-id="projectId" :artifact-ref="zoomArtifactRef" />
    </template>

    <div v-else-if="project" class="flex min-h-0 grow flex-col-reverse lg:flex-row">
      <!-- 左栏：过程（384px，独立滚动）；窄屏在下半 -->
      <aside class="flex min-h-0 flex-1 basis-0 flex-col lg:w-96 lg:flex-none lg:border-r lg:border-border">
        <ShellDemoBanner v-if="hasDemo" :reason="demoReason" flush />
        <ShellConnectionStrip v-if="loaded && !connected" />

        <!-- 窄屏：运行状态挪到过程区顶部第一行（§8） -->
        <div
          v-if="runStatus && !race"
          class="flex items-center gap-1.5 border-b border-border px-4 py-2 text-xs font-medium tabular-nums lg:hidden"
          :class="runStatus.spin ? 'text-info' : 'text-warning'"
          role="status"
          aria-live="polite"
        >
          <UIcon name="i-lucide-loader-circle" class="size-4 shrink-0" :class="{ 'animate-spin': runStatus.spin }" />
          <span>{{ runStatus.text }}</span>
        </div>

        <StreamCardStream
          :project-id="projectId"
          :cards="mainCards"
          :language="project.language"
          :connection-lost="loaded && !connected"
          :current-run-id="project.run?.id ?? null"
          :drafts="project.drafts"
          class="min-h-0 grow"
          @preview-draft="previewDraft"
          @back-to-current="backToCurrent"
          @prefill="prefillComposer"
        />

        <div class="flex-none">
          <p v-if="waitLine" class="px-4 pb-1 text-xs text-muted tabular-nums">{{ waitLine }}</p>
          <p v-if="sendError" class="px-4 pb-1 text-xs text-error" role="alert">{{ sendError }}</p>
          <QueueStrip :project-id="projectId" :items="queue" />
          <Composer
            ref="composerRef"
            v-model:mode="followMode"
            :disabled="composerDisabled"
            :reason="composerReason"
            :running="composerRunning"
            :max-chars="2000"
            @send="onSend"
            @stop="onStop"
          />
        </div>
      </aside>

      <!-- 右栏：预览（占满剩余）；窄屏在上半；Plan 等待时是只读的计划面板 -->
      <main class="flex min-h-0 flex-1 basis-0 flex-col">
        <template v-if="waitingForPlan">
          <div class="min-h-0 grow overflow-y-auto p-6 lg:px-8 lg:py-6">
            <PlanPanel :plan="planCard" :spec="specCard" :question="questionCard" :language="project.language" />
          </div>
        </template>
        <template v-else>
          <ShellPreviewToolbar
            :version-number="currentVersion?.number ?? null"
            :demo="previewDemo"
            :ribbon="previewMode === 'draft' ? 'draft' : previewMode === 'history' ? 'history' : 'none'"
            :ribbon-version-number="historyVersion?.number"
            @back-to-current="backToCurrent"
            @reload="reloadPreview"
          />
          <div class="relative min-h-0 grow">
            <PreviewFrame
              v-if="previewSrc"
              :key="previewKey"
              :project-id="projectId"
              :src="previewSrc"
              :title="t('shell.previewTitle')"
              @error="onPreviewError"
            />
            <div v-else class="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
              <UIcon name="i-lucide-file-box" class="size-8 text-dimmed" />
              <p class="text-sm text-muted">{{ t('shell.previewEmpty') }}</p>
            </div>
            <div
              v-if="previewError && previewSrc"
              class="absolute inset-x-4 top-4 flex items-center gap-2 rounded-lg bg-elevated p-3 text-sm"
              role="alert"
            >
              <UIcon name="i-lucide-triangle-alert" class="size-4 shrink-0 text-warning" />
              <span>{{ previewError }}</span>
              <UButton
                variant="outline"
                color="neutral"
                size="sm"
                class="ms-auto"
                :label="t('shell.reload')"
                @click="reloadPreview"
              />
            </div>
          </div>
        </template>
      </main>
    </div>

    <!-- 版本恢复：确认后由平台复制为新的当前版本，历史只增不改（version-restore PRD §2.2） -->
    <UModal
      v-model:open="restoreOpen"
      :title="t('shell.restoreTitle')"
      :description="restoreTarget ? t('shell.restoreBody', { n: restoreTarget.number }) : ''"
    >
      <template #footer>
        <div class="flex justify-end gap-2">
          <UButton variant="outline" color="neutral" size="lg" :label="t('overlay.cancel')" :disabled="restoring" class="max-lg:min-h-11" @click="restoreOpen = false" />
          <UButton color="primary" size="lg" :label="t('shell.restore')" :loading="restoring" :disabled="restoring" class="max-lg:min-h-11" @click="confirmRestore" />
        </div>
      </template>
    </UModal>

    <!-- 导出：确认后下载。React 版本是 vite 工程 zip；旧单文件版本仍是自包含 HTML（ADR-0031 收敛补记：只读兼容） -->
    <UModal v-model:open="exportOpen" :title="t('shell.exportTitle')"
      :description="exportTarget?.form === 'react' ? t('shell.exportBodyReact') : t('shell.exportBodyHtml')">
      <template #footer>
        <div class="flex justify-end gap-2">
          <UButton variant="outline" color="neutral" size="lg" :label="t('overlay.cancel')" class="max-lg:min-h-11" @click="exportOpen = false" />
          <UButton color="primary" size="lg" :label="t('shell.export')" class="max-lg:min-h-11" @click="confirmExport" />
        </div>
      </template>
    </UModal>

    <!-- 行为层验证由这个隐藏沙箱执行；页面在场才有人验证（架构 §7.3） -->
    <PreviewVerifierFrame v-if="project" :project="project" />
  </div>
</template>
