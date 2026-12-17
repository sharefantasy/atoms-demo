<script setup lang="ts">
// 职责：藏在页面里的验证沙箱——发现等待验证的运行或赛马一路，串行执行行为层验证并把结果交回接口层。
// 对应的决策：ADR-0005（验证在浏览器做）、架构 §7.3 的消息表。页面关掉就没有人执行，运行按时间上限收尾。
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Project } from '../../../shared/types/platform'
import { SANDBOX_PERMISSIONS } from '../../../shared/sandbox'
import { useArtifactUrl } from '../../composables/useArtifactUrl'
import { collectVerifyTargets, createVerifier } from '../../composables/useVerification'

const props = defineProps<{ project: Project }>()

const frameRef = ref<HTMLIFrameElement | null>(null)
const { artifact } = useArtifactUrl(() => props.project.id)
const sandbox = SANDBOX_PERMISSIONS

const verifier = createVerifier({
  projectId: () => props.project.id,
  getFrame: () => frameRef.value,
  artifactUrl: (ref) => artifact(ref, { verify: true }),
})

function onMessage(event: MessageEvent): void {
  verifier.handleMessage(event)
}

watch(
  () => props.project,
  (project) => verifier.submit(collectVerifyTargets(project)),
)

// 首次提交放在挂载之后：沙箱的 iframe 此时才存在，否则验证会在 iframe 还没挂载时被判成"没有渲染出来"
onMounted(() => {
  window.addEventListener('message', onMessage)
  if (props.project) verifier.submit(collectVerifyTargets(props.project))
})
onBeforeUnmount(() => {
  window.removeEventListener('message', onMessage)
  // 未完成的验证从处理中集合去掉：刷新页面后会重新验证（不变量 7）
  verifier.dispose()
})
</script>

<!-- 视觉上隐藏但仍在文档里（不用 display:none，浏览器才会加载并执行沙箱） -->
<template>
  <iframe
    ref="frameRef"
    title="行为验证沙箱"
    aria-hidden="true"
    tabindex="-1"
    :sandbox="sandbox"
    referrerpolicy="no-referrer"
    class="pointer-events-none fixed top-0 left-[-10000px] h-px w-px border-0 opacity-0"
  />
</template>
