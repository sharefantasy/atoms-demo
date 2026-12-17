import { getQuery } from 'h3'
import { z } from 'zod'
import { api, parse } from '../platform/http'
import { getRuntime } from '../runtime'

export default api(async (event) => {
  const query = getQuery(event)
  const lang = parse(z.enum(['zh', 'en']).default('zh'), query.lang)
  return { examples: getRuntime().pipeline.demoExamples(lang) }
})
