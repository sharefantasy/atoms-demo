export declare function parseEnvText(text: string): Record<string, string>
export declare function mergeDeployEnv(input: {
  example: string
  local: string
  server: string
  forced: Record<string, string>
}): Record<string, string>
