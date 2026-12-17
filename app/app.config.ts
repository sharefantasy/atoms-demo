// 组件库的运行时配置：主色与中性色，加上规格裁决的三处外观修正（次按钮描边、浮层动画、骨架不闪烁）与输入框描边。
// 出处：《界面设计》§2.3、§2.5、§11、§12；覆盖写法以 node_modules/@nuxt/ui 的主题默认值为准。
export default defineAppConfig({
  ui: {
    colors: {
      primary: 'indigo',
      neutral: 'zinc',
    },
    // 骨架静止：默认带 animate-pulse，规格要求骨架不闪烁（§2.5）
    skeleton: {
      base: 'animate-none rounded-md bg-elevated',
    },
    // 对话框：默认内容动画带缩放，改成纯淡入 150 毫秒（§2.5）
    modal: {
      variants: {
        transition: {
          true: {
            content:
              'data-[state=open]:animate-[fade-in_150ms_var(--ease-out)] data-[state=closed]:animate-[fade-out_150ms_var(--ease-out)]',
          },
        },
      },
    },
    // 浮层：默认 100 毫秒缩放，改成纯淡入 150 毫秒（§11）
    popover: {
      slots: {
        content:
          'bg-default shadow-lg rounded-md ring ring-default data-[state=open]:animate-[fade-in_150ms_var(--ease-out)] data-[state=closed]:animate-[fade-out_150ms_var(--ease-out)] origin-(--reka-popover-content-transform-origin) focus:outline-none pointer-events-auto',
      },
    },
    // 次按钮（neutral + outline）：默认描边 ring-accented 对页面底 1.7 : 1，按 §12 的裁决换成强描边色
    button: {
      compoundVariants: [
        {
          color: 'neutral' as const,
          variant: 'outline' as const,
          class:
            'ring-edge text-default bg-default hover:bg-elevated active:bg-elevated disabled:bg-default aria-disabled:bg-default focus-visible:ring-edge',
        },
      ],
    },
    // 输入框与多行输入框：描边同样用强描边色（§12）
    input: {
      variants: {
        variant: {
          outline: 'text-highlighted bg-default ring ring-inset ring-edge',
        },
      },
    },
    textarea: {
      variants: {
        variant: {
          outline: 'text-highlighted bg-default ring ring-inset ring-edge',
        },
      },
    },
  },
})
