// 生成物取数地址：/api/projects/<id>/artifact?ref=<ref>；verify 时加 &verify=1（服务端据此注入验证模式的运行时）。
import { toValue, type MaybeRefOrGetter } from 'vue'
import { withBase } from '../utils/withBase'

export interface ArtifactUrlOptions {
  verify?: boolean
}

export function useArtifactUrl(projectId: MaybeRefOrGetter<string>): {
  artifact: (ref: string, opts?: ArtifactUrlOptions) => string
} {
  function artifact(ref: string, opts?: ArtifactUrlOptions): string {
    const id = toValue(projectId)
    let url = withBase(`/api/projects/${encodeURIComponent(id)}/artifact?ref=${encodeURIComponent(ref)}`)
    if (opts?.verify) url += '&verify=1'
    return url
  }
  return { artifact }
}
