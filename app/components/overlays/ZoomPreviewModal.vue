<script setup lang="ts">
// 放大预览：对话框里看一个生成物的完整预览（§7）；Esc 与点遮罩关闭由 UModal 提供。
import { useI18n } from '~/composables/useI18n'
import { useArtifactUrl } from '~/composables/useArtifactUrl'

const props = defineProps<{
  projectId: string
  /** 生成物的取法：`v:`、`d:`、`r:` 开头；为空时不打开。 */
  artifactRef: string | null
}>()

const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n()
const { artifact } = useArtifactUrl(() => props.projectId)
</script>

<template>
  <UModal
    v-model:open="open"
    :ui="{ content: 'w-[min(1080px,calc(100vw-2rem))] max-w-[min(1080px,calc(100vw-2rem))]' }"
  >
    <template #content>
      <div class="flex h-[min(80dvh,720px)] flex-col bg-default">
        <div class="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
          <UIcon name="i-lucide-maximize-2" class="size-4 shrink-0 text-muted" />
          <span class="text-sm font-medium">Preview</span>
          <span class="grow" />
          <UButton
            variant="ghost"
            color="neutral"
            size="sm"
            icon="i-lucide-x"
            :aria-label="t('overlay.close')"
            @click="open = false"
          />
        </div>
        <div v-if="artifactRef" class="min-h-0 grow">
          <PreviewFrame :project-id="projectId" :src="artifact(artifactRef)" :title="t('shell.previewTitle')" />
        </div>
      </div>
    </template>
  </UModal>
</template>
