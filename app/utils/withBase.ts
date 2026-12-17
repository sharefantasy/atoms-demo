// 部署在网关子路径下时的地址前缀（构建期由 ATOMS_BASE_PATH 注入，见 nuxt.config 与部署方案 §2）。
// 单独放一个零依赖的小模块：行为层验证的驱动（useVerification）会被单测直接导入，不能经过 Nuxt 运行时的依赖链。
declare const __ATOMS_BASE__: string | undefined

/** 给地址加前缀；根路径部署与测试环境（没有这个 define）都是空串，行为不变。 */
export function withBase(url: string): string {
  return (typeof __ATOMS_BASE__ === 'string' ? __ATOMS_BASE__ : '') + url
}
