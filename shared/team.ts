// 五个角色的定义，服务端与界面共用（ADR-0022）：标识、名字、固定的顺序。
// 名字集中在这里，可以整体替换；职位随界面语言变，放在界面的词典里；头像图标是界面层的事。

export const PERSPECTIVE_ROLES = ['product', 'design', 'engineer', 'verifier'] as const

export type PerspectiveRole = (typeof PERSPECTIVE_ROLES)[number]
export type TeamRole = 'main' | PerspectiveRole

/** 名字不随界面语言变。 */
export const TEAM_NAMES: Record<TeamRole, string> = {
  main: 'Alice',
  product: 'Bob',
  design: 'Carol',
  engineer: 'Dave',
  verifier: 'Eve',
}
