# SmallPen HTML 存储格式

更新：2026-11-07。状态：实施中，决定见第 15 节，进度见第 16 节。

## 1. 目标

- `.smallpen` 目录里的文件改成 HTML 子集，外加一个 `tokens.css`。旧 JSON 格式废弃，不做兼容和迁移。
- AI 直接读写这些文件，不再通过 CLI 写入命令。
- CLI 只做三件事：`check` 检查格式和规则；`view`/`export` 渲染预览；`changes` 报告改动。
- 渲染仍用 App 的 WASM 渲染器。子集同时要保证以后能在浏览器里直接显示（配一份生成的样式表和一小段脚本）。

## 2. 总规则

1. 页面和组件文件里只有 class：没有 `style` 属性，没有 `<style>`，没有 `<script>`。
2. CSS 只出现在 `tokens.css`，只能声明 Token、主题和字体。
3. SmallPen 专用信息放在 `data-*` 属性或 `sp-*` 自定义元素上，标准 HTML 解析器都能读。
4. 像 HTML、CSS、Tailwind v4 的写法，含义就和它们一样；读的时候接受它们的常见写法，写回时每样东西只用一种写法。检查器只拒绝 App 做不到的写法，并说明该怎么写。
5. 非必要不加新语法。只有 Penpot 有、标准里没有的东西才用自己的写法：`data-*` 属性、`sp-*` 元素、`type-*`、`pin-*-center|scale`、描边位置、`_hidden`。
6. 名字就是身份，文件里不出现 ID。
7. 能推导的不存：弹性布局里的位置和尺寸、文字尺寸、ID、画布坐标都在读取时计算。文件只存设计意图。

## 3. 包结构

```
product.smallpen/
  index.html                          包入口：包名、包 ID、主题默认值
  tokens.css                          Token、主题、字体
  components/*.html                   组件，一个文件可放多个，一个组件一个文件最好找
  pages/<模块>/<页面>[.<平台>].html     页面
  assets/                             图片
  assets/fonts/                       字体文件（TTF、OTF、WOFF）
```

- 路径决定模块和页面名：`pages/Tasks/Board.html` 是 `Tasks / Board`；模块文件夹可以省略，`pages/Home.html` 就是 `Home`。
- 平台写在后缀：无后缀是 desktop，另有 `.mobile`、`.tablet`。同一页面的几个平台版本是同名的几个文件。
- 其他位置的文件，check 给出 warning 并忽略。

### index.html

```html
<!doctype html>
<html data-mode="light" data-language="zh-cn">
<head>
  <meta charset="utf-8">
  <title>Flowboard</title>
  <meta name="smallpen:package-id" content="pkg_7f3a91c2">
</head>
<body></body>
</html>
```

- `<title>` 是包名。
- 可选 `<meta name="smallpen:default-page" content="Tasks/Board">` 指定默认页面；不写时用第一个流程起点，再不行用第一个页面。
- `<html>` 上的 `data-<组>` 是该主题组的项目默认选项。没写的组用名为 `default` 的选项，没有就用第一个。
- `package-id` 由 `project init` 生成，AI 不用管。
- `<body>` 留给以后的浏览器目录页，CLI 读取时忽略。

## 4. Token 与主题：tokens.css

```css
:root {
  --color-brand: #2563eb;
  --color-on-brand: #ffffff;
  --color-primary: var(--color-brand);
  --spacing-4: 16px;
  --radius-md: 8px;
  --type-label: 600 14px/1.4 "Source Sans Pro";
  --type-label--tracking: 0.5px;
  --shadow-card: 0 2px 8px 0 #00000033;
  --string-save: "保存";
  --flag-show-badge: true;
}

:root[data-mode="dark"] {
  --color-brand: #93c5fd;
}

:root[data-language="en"] {
  --string-save: "Save";
}

@font-face {
  font-family: "Noto Sans SC";
  src: url("assets/fonts/NotoSansSC-Regular.otf");
  font-weight: 400;
  font-style: normal;
}
```

- `:root` 块是基础值。每个 `:root[data-<组>="<选项>"]` 块是一个主题选项，只写它要改的 Token；空块也算声明了这个选项。
- 主题组和选项从这些选择器里读出来，不另外登记。组名和选项名用小写字母、数字和横线。
- App 里新建或导入的 Token 常用 `color.brand` 这种名字。写回时改成 tokens.css 的名字：转小写，其他字符换成横线，缺类型前缀就补上（`core.color.Brand` → `--color-core-color-brand`），别名跟着改；主题组和选项同样转小写加横线。id 不变，绑定不受影响。
- Token 名就是变量名去掉 `--`。前缀决定类型和能用在哪些 class 上：

| 前缀 | 类型 | 值 | class |
|---|---|---|---|
| `--color-` | color | `#rgb`、`#rrggbb`、`#rrggbbaa` | `bg-` `text-` `border-` `fill-` `stroke-` |
| `--spacing-` | spacing | `16px` | `p-` `px-` `py-` `pt-` `pr-` `pb-` `pl-` `m-` `mx-` `my-` `mt-` `mr-` `mb-` `ml-` `gap-` `gap-x-` `gap-y-` |
| `--size-` | sizing | `48px` | `w-` `h-` `min-w-` `max-w-` `min-h-` `max-h-` |
| `--radius-` | border-radius | `8px` | `rounded-` `rounded-tl-` `rounded-tr-` `rounded-br-` `rounded-bl-` |
| `--border-` | stroke-width | `1px` | `border-` |
| `--shadow-` | shadow | CSS `box-shadow` 写法，可多层 | `shadow-` |
| `--opacity-` | opacity | `0` 到 `1` | `opacity-` |
| `--type-` | typography | CSS `font` 简写；字距另写 `--type-<名>--tracking` | `type-` |
| `--font-` | font-family | `"Family"` | `font-` |
| `--font-weight-` | font-weight | `100` 到 `950` | `font-` |
| `--text-` | font-size | `14px` | `text-` |
| `--tracking-` | letter-spacing | `0.5px` | `tracking-` |
| `--string-` | string | `"文字"` | `data-text` |
| `--flag-` | boolean | `true` 或 `false` | `data-visible` |

- class 名是「class 前缀 + 去掉类型前缀的 Token 名」：`--color-surface` 对应 `bg-surface`，`--spacing-card` 对应 `p-card`，和 Tailwind v4 的主题变量一样。Token 按用途起名，不按尺码。两个 Token 生成同一个 class（如 `--color-sm` 和 `--text-sm` 都生成 `text-sm`）时报错。
- 别名用 `var(--另一个 Token)`，类型必须相同。不允许 `calc()` 等其他函数。
- 长度只用 `px`，`0` 可以不写单位。
- 颜色的透明度写在 8 位十六进制里（`#2563ebb3`）。App 设的透明度是整数百分比，每个百分比对应唯一的字节，所以读回时还原成那个百分比（`b3` 读作 0.7）。
- 行高没有单独的 Token 类型（Penpot 没有），写在 typography Token 里，或用 `leading-*`（见第 6 节）。
- `@font-face` 的 `src` 只能指向 `assets/fonts/` 里的一个 TTF、OTF 或 WOFF 文件，每个字重和字形写一条。只用内置的 Source Sans Pro 时不用写。

## 5. 元素

| 写法 | 节点 | 说明 |
|---|---|---|
| `<body>` | 页面根 | 默认尺寸：desktop 1440×900，mobile 390×844，tablet 834×1194 |
| `<div>` | FRAME | 容器 |
| `<div data-shape="rectangle">` | RECTANGLE | 不能有子元素 |
| `<div data-shape="ellipse">` | ELLIPSE | 只能用在页面里 |
| `<div data-shape="group">` | GROUP | 只能用在页面里 |
| `<div data-shape="mask">` | GROUP（蒙版） | 第一个子元素（最底层）是蒙版形状，按它的轮廓裁切其余子元素，和 App 的 Ctrl+M 一样。蒙版组的大小取自蒙版形状，不写 `w-` `h-`；蒙版形状放在 `left-[0px] top-[0px]`，移动整组时改组的 `left` `top`。只能用在页面里 |
| `<p>` | TEXT | 内容是文字，里面可以有 `<span>`（分段样式）和 `<br>` |
| `<img src="…">` | IMAGE | `src` 指向 `assets/` 里的文件 |
| `<svg viewBox="…"><path d="…"/></svg>` | PATH | 一个 `<svg>` 只放一个 `<path>`；只能用在页面里 |
| `<sp-use component="…">` | INSTANCE | 见第 7 节 |

`section`、`button`、`h1`、`a`、单独的 `span` 等其他标签都报 `unknown_element`，并提示该用哪个。

通用属性：

| 属性 | 含义 |
|---|---|
| `data-name` | 名字。同一父元素下不能重名（不分大小写）；App 存出重名时，写回自动编号为「名字 2」。省略时文字用内容，其他用类型名，重复的加序号。要被连线、覆盖或跟踪改动的元素应写名字 |
| `data-click` `data-press` `data-hover` `data-mouse-enter` `data-mouse-leave` `data-after-delay` | 原型交互：点击、按下时、悬停时、鼠标移入、鼠标移出、延时后，见第 8 节 |
| `data-text` | 绑定 string Token：`data-text="save"` 绑定 `--string-save`；写了它，元素里的文字只作说明，不参与显示 |
| `data-visible` | 绑定 boolean Token：`data-visible="badge"` 绑定 `--flag-badge` |
| `data-typography` | 文字和文字片段引用的本地排版样式 ID |
| `data-fills-styles`、`data-strokes-styles` | 按图层顺序用逗号分隔本地颜色样式 ID，未绑定的层留空 |
| `data-boolean` | 用于 `data-shape="group"`，取值 `union`、`difference`、`intersection` 或 `exclude`。保留子图层及顺序，打开时重新计算路径。拼合后改用 `<svg>` 保存结果 |
| `data-locked`、`data-proportion-lock`、`data-hide-fill-on-export` | 图层锁定、比例锁定、导出时隐藏填充，值为 `true` 或 `false` |
| `data-grids`、`data-exports` | 画板辅助网格与图层导出预设，值为经过 HTML 转义的 JSON 数组 |
| `data-background`、`data-pixel-grid-color`、`data-pixel-grid-opacity` | 只写在 `<body>` 上，分别记录画布背景色、像素网格颜色（`#rrggbb`）和透明度（0 到 1） |
| `<path fill-rule="evenodd">` | SVG 路径的填充规则，支持 `evenodd` 和 `nonzero`，可在已导入的 SVG 属性面板中选择 |
| `data-stroke-details` | 按描边顺序记录端点与虚线参数。每项可含 `capStart`、`capEnd`、`dash`、`gap` |
| `class` | 样式和布局 |

本地共享样式在 `index.html` 的头部用 `<meta name="smallpen:color">` 和 `<meta name="smallpen:typography">` 保存，每条的 `content` 是经过 HTML 转义的 JSON 记录，包含 ID、名称、分组路径和颜色或排版参数。Token 仍在 `tokens.css` 中定义。

子元素按书写顺序显示；重叠时后写的在上面。

## 6. class 词汇表

写法就是 Tailwind v4，含义和 Tailwind、CSS 一样，不依赖 Tailwind 编译器。值分三种：

- **设计决定**：按用途命名的 Token（`bg-surface`、`p-card`、`rounded-control`、`type-title`）。正常情况都这样写。
- **一次性的值**：方括号里的字面值（`bg-[#ff0000]`、`w-[240px]`，空格写成 `_`）。
- **Tailwind 默认刻度**（`p-4` 是 16px，`rounded-lg` 8px，`text-sm` 14px 行高 20px，`font-bold`，`shadow-md`，`leading-6`，`opacity-50`，`border-2`，`bg-white`）：读成和方括号一样的写死的数，不是 Token，不能当设计系统用。包里有同名 Token 时用 Token，和 Tailwind 里主题变量覆盖默认值一样。

同一个写死的值在很多地方出现时，check 给出 `repeated_raw_value` 警告：这些地方如果是同一个设计决定，就给它起个 Token。Tailwind 的色板（`bg-blue-500`）和字体栈（`font-mono`）不内置，颜色和字体用 Token 或字面值。

### 布局

| class | 含义 |
|---|---|
| `flex` 加 `flex-row`、`flex-col`、`flex-row-reverse` 或 `flex-col-reverse` | 弹性布局。不写 `flex` 或 `grid` 的容器按 `left-*`、`top-*` 放子元素（Penpot 的无布局画板） |
| `grid` 加 `grid-cols-3` 或 `grid-cols-[240px_1fr_auto_25%]`，`grid-rows-*` 同理 | 网格布局。轨道：`px` 固定，`fr` 分剩余空间，`auto` 随内容，`%` 占网格的比例。不写 `grid-cols` 时是一列 `1fr`；行按子元素需要自动加 `auto` 行。`grid-flow-col` 改为按列排，这时自动加的是列 |
| `col-start-N` `row-start-N` `col-span-N` `row-span-N` | 网格子元素的位置和跨度。子元素按书写顺序放：写了起始线的放到那里，没写的放进按行顺序第一个放得下的空格；格子已被前面的子元素占了就报 `grid_cell_taken` |
| `justify-items-*`、`justify-self-*`、`content-*` | 网格里格子内的水平对齐（整体、单个），以及轨道整体的垂直分布；`items-*`、`self-*` 是垂直对齐，`justify-*` 是轨道整体的水平分布 |
| `flex-wrap` | 换行 |
| `items-start` `items-center` `items-end` `items-stretch` | 交叉轴对齐。和 CSS 一样默认是 `stretch`：交叉方向没写尺寸的子元素被拉满，写了尺寸的按起点摆放；容器在这个方向上随内容时不拉伸。文字只横向拉伸（纵向拉不拉看起来一样），组件副本保持组件大小。App 里新建的布局是靠起点，写回时写 `items-start` |
| `justify-start` `justify-center` `justify-end` `justify-between` `justify-around` `justify-evenly` | 主轴分布 |
| `self-start` `self-center` `self-end` `self-stretch` | 单个子元素的对齐 |
| `gap-*` `p-*` `m-*` 等 | 间距、内边距、外边距 |
| `absolute` | 弹性或网格布局里的子元素不参加排版，按位置放；在没有布局的容器里本来就按位置放 |
| `flex-1` `grow` | 沿父元素的方向填满，同主轴上的 `w-full`/`h-full`；`shrink-0` `flex-none` 等不起作用（App 里不收缩） |
| `relative` `block` `inline-block` `inline-flex` | 前三个不起作用（`<div>` 本来就是这样），`inline-flex` 同 `flex` |
| `z-[n]` | 层级 |
| `left-*` `top-*` `right-*` `bottom-*` `inset-*` `inset-x-*` `inset-y-*` | 在画板里定位，同时决定父元素缩放时怎么跟随（Penpot constraints），和 CSS 的绝对定位一样：只写 `right` 贴右边，`left` 加 `right` 两边都贴、宽度跟着父元素变（这时不写 `w-*`），`inset-0` 铺满，`-inset-1` 向外 4px。分组里的子元素只用 `left` `top` |
| `fixed-scroll`、`scroll-normal` | 在预览里随画板滚动时保持位置固定，或恢复正常滚动 |
| `pin-x-center` `pin-x-scale`，`pin-y-*` 同理 | 居中跟随、按比例缩放，CSS 里没有对应写法 |

### 尺寸

| class | 含义 |
|---|---|
| `w-[240px]`、`w-<size Token>` | 固定宽度 |
| `w-fit` | 随内容（hug），只用于弹性或网格容器、组件副本和文字 |
| `w-full` | 填满（fill），只用于弹性或网格布局里的子元素；在主轴上平分剩余空间，在交叉轴上和网格格子里撑满 |
| `min-w-*` `max-w-*` | 只用于 `w-full` 的元素 |

`h-*` 同理；`size-*` 同时设宽高。长度可以用 Tailwind 刻度（`w-64` 是 256px，`w-md` 是 448px）。省略时：弹性或网格布局在交叉方向上拉满子元素（见上）；其余情况下弹性容器和文字随内容，组件副本和组件一样大，其他元素必须写尺寸。百分比（`w-1/2`）、`w-auto`、`w-screen` 不接受，改用 `w-full` 或 `w-fit`。

等高卡片：和 CSS 一样，卡片不写高度就被拉满格子。但随内容的行只按不填满的子元素算高度，所以网格随内容时要给行定高（`grid-rows-[160px_160px]`），或者让一张卡片随内容、其他拉满，或者所有卡片用同一个高度。

### 外观

| class | 含义 |
|---|---|
| `bg-*` | 填充：颜色；CSS 渐变 `bg-[linear-gradient(to_bottom,#2563eb,#93c5fd)]`、`linear-gradient(135deg,…)`、`to_bottom_right`、`radial-gradient(#fff,#fff0)`（以中心为圆心的椭圆）、`radial-gradient(closest-side,…)`；CSS 写不出的起止点用 `linear-gradient(from_0.3_0_to_0.7_1,…)`、`radial-gradient(from_0.5_0.5_to_1_1_width_0.8,…)`（相对元素的 0–1 坐标，和 Penpot 一致）；或图片 `bg-[url(../assets/photo.webp)]`（后面可跟透明度 `_0.8`）。`bg-transparent` 等于 `bg-none` |
| `bg-[层,层,…]` | 多层填充，和 CSS `background` 一样最上层写在最前：`bg-[url(../assets/photo.webp)_0.8,linear-gradient(…),var(--color-brand)]`。列表里用 `var(--color-*)` 绑定颜色 Token；`url()` 里的下划线保留原样，文件名里的空格写成 `%20` |
| `border`、`border-*` | 描边宽度或颜色，按 Token 类型或字面值区分；`border` 等于 `border-[1px]`，`border-0` 是 0 |
| `border-[描边,描边,…]` | 多条描边，最上面的写在最前：每条写宽度、颜色，可选样式（`solid` `dashed` `dotted` `mixed`）和位置（`inside` `center` `outside`），例如 `border-[1px_#e5e7eb,2px_dashed_var(--color-brand)_outside]` |
| `border-t` `border-b-0` `border-b-*` 等 | 单边宽度，`t` `r` `b` `l` 四边；不带数值是 1px；没写的边用 `border` 的宽度，没写 `border` 时是 0，和 CSS 一样：`border-b border-outline` 只画底边 |
| `border-solid` `border-dashed` `border-dotted` | 描边样式 |
| `border-inside`（默认）`border-center` `border-outside` | 描边位置 |
| `border-hidden`、`border-shown` | 保留描边但不画出来，相当于 App 描边旁的眼睛按钮；`border-shown` 用在变体里恢复。描边列表里给单条描边加 `hidden`：`border-[1px_#e5e7eb_hidden,2px_#111111]`；`<svg>` 上写 `stroke-hidden` |
| `rounded-*` `rounded-tl-*` 等 | 圆角；`rounded` 4px，`rounded-lg` 8px 等按 Tailwind；`rounded-full` 是胶囊或圆形（9999px）；有同名 Token 时用 Token |
| `shadow-*` | 阴影；`shadow` `shadow-md` 等按 Tailwind；在某一层末尾加 `hidden` 保留但不画：`shadow-[0_2px_8px_0_#00000033_hidden,inset_0_1px_0_0_#ffffff]` |
| `opacity-*` | 不透明度：`opacity-[0.5]` 或 `opacity-50` |
| `blur-[4px]` `backdrop-blur-[8px]` | 图层模糊、背景模糊（`blur` 8px，`blur-sm` 等按 Tailwind）；`blur-[4px_hidden]` 保留但不生效；`blur-none`、`backdrop-blur-none` 去掉 |
| `mix-blend-*` | 混合模式 |
| `rotate-[45deg]` `flip-x` `flip-y` | 旋转、翻转 |
| `overflow-visible` | 不裁剪子元素（默认裁剪，同 Penpot） |
| `hidden`、`shown` | 隐藏、显示；`shown` 用在变体或覆盖里恢复显示 |
| `fill-*` `stroke-*` `stroke-[2px]` | 只用于 `<svg>` 路径 |

### 文字

| class | 含义 |
|---|---|
| `type-*` | 字体样式 Token：字体、字号、字重、行高、字距一起设。同一段文字再写 `leading-*`、`text-[…]`、`font-*`、`tracking-*` 时，那一项用单写的（和书写顺序无关，同 Tailwind），其余仍跟着 Token，并给出 `typography_overridden` 警告 |
| `font-*` | 字体或字重：`font-[Inter]`、`font-[600]`、`font-semibold` |
| `text-*` | 字号或颜色；`text-sm` 等按 Tailwind 同时设字号和行高，`text-sm/6` 另写行高；`text-left` `text-center` `text-right` `text-justify` 是对齐 |
| `leading-*` | 行高，同 CSS：数字是字号的倍数（`leading-[1.5]`），带 `px` 是像素（`leading-[20px]`）；`leading-6` 是 24px，`leading-tight` 等按 Tailwind。App 只存倍数，像素按字号换算 |
| `tracking-*` | 字距：`tracking-[0.5px]`、`tracking-[0.02em]`、`tracking-wide`；`em` 按字号换算成像素 |
| `whitespace-normal` `whitespace-pre-wrap` `whitespace-pre` `whitespace-pre-line` `whitespace-nowrap` | 空格和换行，同 CSS |
| `italic` `uppercase` `lowercase` `capitalize` `underline` `line-through` | 字形、大小写、装饰 |
| `align-top` `align-middle` `align-bottom` | 文字在框内的垂直位置 |

文字默认宽高都随内容；定宽（`w-[…]`、`w-full` 或被拉满）时换行、高度随内容；宽高都固定就是固定文本框。空格和换行同 HTML：连续空格合成一个，源码里的换行算空格，`<br>` 才换行；`whitespace-pre-wrap` 保留空格和换行，`whitespace-pre-line` 只保留换行。App 写回时，文字里有会被合并的空格就加上 `whitespace-pre-wrap`。定宽文字一定换行，所以 `whitespace-nowrap` 只用于不定宽的文字；App 没有省略号，`truncate`、`line-clamp-*` 会报错。

## 7. 组件、变体、实例

### 定义

```html
<sp-component name="Button" props="Style: primary | secondary; Size: sm | md">
  <div class="flex flex-row items-center px-4 py-2 bg-brand rounded-md">
    <p data-name="Label" class="type-label text-on-brand">Button</p>
  </div>
  <sp-variant when="Style: secondary" class="bg-surface border border-brand">
    <p data-name="Label" class="text-brand"></p>
  </sp-variant>
  <sp-variant when="Size: md" class="px-6 py-3"></sp-variant>
</sp-component>
```

- `<sp-component>` 里第一个元素是组件本体，所有变体共用。
- `props` 列出属性和取值，第一个取值是默认值，每种组合都是一个变体。没有 `props` 就只有一个变体。
- `<sp-variant when="…">` 写符合条件的变体相对本体的改动，按书写顺序叠加：
  - 它自己的 class 改本体的根；
  - 它的子元素按 `data-name` 找本体里的部件，改那个部件；中间层级照原结构写出，不写 class 就是不改；
  - 同一属性的 class，后写的覆盖先写的（`bg-surface` 覆盖 `bg-brand`）；
  - 部件里写了文字或 `data-text` 就替换本体的文字或字符串 Token，都没写就不改：`<p data-name="Status" data-text="done"></p>`；
  - 部件上只能写 `data-name`、`class`、`data-text`（`<p>`）和 `props`（`<sp-use>`）；连线、`data-visible` 等其他属性所有变体相同，写在本体上，写在规则里会报 `override_not_allowed`；
  - 变体之间结构不同时，本体放全部部件，用 `hidden` 和 `shown` 控制。App 只给某些变体加了图层时，写回也是这样：图层写进本体并隐藏，有它的变体规则里写 `shown`。
  - 规则里写 `<sp-use data-name="…" props="…">` 会重写这个副本：它的 `props` 和子元素整体替换本体里那个副本的属性和覆盖。
- 组件里不能用 ELLIPSE、GROUP、PATH，图标用 `<img>`。

### 实例

```html
<sp-use component="Button" props="Style: secondary" data-name="Cancel" class="w-full">
  <p data-name="Label">取消</p>
</sp-use>
```

- `props` 选变体，没写的属性用默认值。
- 实例自己的 class 改实例的根，例如尺寸和填充。不写 `w-`/`h-` 时和组件一样大：组件定高 44px，副本也是 44px；组件随内容，副本也随内容。要让副本随内容就写 `w-fit`/`h-fit`。
- 子元素是覆盖，规则同变体：按名字找部件，改文字或 class。不能加新子元素，实例没有任意内容插槽。
- 给嵌套实例换变体：`<sp-use data-name="Icon" props="Size: lg"></sp-use>`，不写 `component`。
- 可覆盖的字段同现在：文字、可见性、填充、描边、圆角、阴影、不透明度、尺寸、字体样式、Token 绑定、变体、连线。

## 8. 页面、原型、画布

```html
<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Board</title>
  <link rel="stylesheet" href="../../tokens.css">
</head>
<body data-flow="main" class="flex flex-row bg-canvas">
  <div data-name="Sidebar" class="w-[240px] h-full p-4">
    <p data-name="Logo" class="type-title">Flowboard</p>
  </div>
  <div data-name="Content" class="flex flex-col w-full h-full p-6 gap-4">
    <sp-use component="Button" data-name="New task" data-click="Tasks/New">
      <p data-name="Label">新建任务</p>
    </sp-use>
  </div>
</body>
</html>
```

- `<head>` 里只能有 `meta`、`title` 和指向 `tokens.css` 的 `link`。CLI 只读 `<body>`。
- 每种触发方式一个属性：`data-click` 点击，`data-press` 按下时，`data-hover` 悬停时，`data-mouse-enter` 鼠标移入，`data-mouse-leave` 鼠标移出，`data-after-delay` 延时后（只用于画板和组件副本）。
- 属性值先写动作：`Tasks/Detail` 跳到同一平台版本的那个页面，那个页面没有这个平台的版本时跳到它的桌面版；`back` 回上一页；`overlay:Dialogs/Confirm` 把另一个页面作为浮层打开；`toggle-overlay:PAGE` 打开或关闭；`close-overlay` 关闭当前浮层，`close-overlay:PAGE` 关闭指定的；`https://…`、`mailto:…`、`tel:…` 打开链接。
- 动作后用 `;` 写选项：`delay: 1500ms`（延时，默认 600ms）；`animation: slide in left 300ms ease-out offset`（`dissolve`、`slide`、`push`，`push` 只用于跳页面；默认 300ms、`linear`）；浮层的 `position: center`（默认）、`top-left` … `bottom-right` 或 `manual 20px 40px`，`relative-to: self`（这个元素；写在副本内部元素上时指这个副本）、`page` 或外层画板、副本的名字（只用于页面；写错时报错会列出能用的名字），`manual` 不写 `relative-to` 时相对 `self`，`close-outside`（点外面关闭），`backdrop`（加背景遮罩）；跳页面的 `preserve-scroll`。
- 例：`<div data-name="Menu button" data-hover="overlay:Menus/Main; position: top-right; close-outside; animation: dissolve 200ms ease-out">`。
- 每条交互可通过 `name` 单独命名，例如 `data-click="Login; name: 退出账号"`。省略时沿用图层名。名称中的 `%` 和 `;` 分别写作 `%25` 和 `%3B`。多个结果的连线仍用各自的结果名。
- 点击和延时跳转支持自定义跳转结果，例如 `data-click="Home; result: 登录成功; result: 账号冻结=Login/Locked; result: 需要验证=Login/Verify"`。单独的名称给默认跳转命名，后续每个 `result: 名称=页面` 添加一条可模拟的分支。名称在同一个动作内须唯一且非空。名称或分支路径中的 `%`、`;`、`=` 分别写作 `%25`、`%3B`、`%3D`。目标沿用页面的平台匹配规则。
- 在原型模式双击画板空白处，从四边的「＋」拖到目标画板即可立刻建立点击跳转；再次从「＋」或分叉处的判断菱形拖到其他画板即可直接追加结果分支（首条默认保持为未命名的默认分支，可随时点选改名）。点「＋」（不拖动）或右侧「添加交互」可配置其他触发器或浮层。点分支线单独编辑，拖线更换目标，拖到空白处或拖动中按 Esc 取消。也可在右侧「编辑」中管理全部跳转结果。想演示提交中的界面，可先跳到等待页，在等待页的延时跳转上设置结果。预览中的选择仅作用于本次体验，不会执行真实请求。
- `<body data-flow="main">` 表示这个页面是原型流程 `main` 的起点。
- `<body data-canvas="onboarding">` 把页面放到另一个画布。默认所有页面在同一个画布上，因为跨画布不能连线。页面在画布上的位置由 CLI 计算。
- App 里新建、还没有页面的画布，写在 `index.html`：`<meta name="smallpen:canvas" content="画布名">`。画布有了页面后，这行由页面的 `data-canvas` 代替。

## 9. 身份和推导

- 页面的身份是模块、页面名和平台（来自路径）；组件是 `name`；元素是从根到它的名字路径；主题选项是组和选项；Token 是变量名。
- 读取时由这些身份生成稳定的内部 ID，同样的内容每次读出同样的 ID。
- 改名等于删掉旧的、新建一个：App 里对它的覆盖和连线会丢；指向旧名字的连线由 check 报 `unknown_link_target`。
- 读取时计算：弹性布局里的位置和尺寸、文字尺寸（用包里的字体测量）、hug 和 fill 的结果、页面在画布上的位置。
- 版本号（revision）是包内全部文件路径和内容的哈希。

## 10. 改动记录

- 不再有写入批次。`changes --since REVISION` 拿两份快照按名字比较，报告方式同现在。
- AI 拿到的每个 revision 都来自某次 CLI 调用，那次调用把快照存进现在的系统缓存目录，容量和过期规则不变。
- App 内的撤销照旧。CLI 不提供撤销，AI 用 Git 或直接改回去。

## 11. check

命令：`smallpen check PACKAGE [--revert [--file PATH]…] [--render] [--json]`。分三层，前两层不渲染：

1. **语法**：HTML 和 CSS 能否解析；有没有子集外的元素、属性、class、CSS 规则；字面值的格式。
2. **规则**：Token、组件、属性、部件、页面、资源是否存在；Token 类型和 class 是否相配；名字是否重复；尺寸和布局是否符合 App 的规则（fill 只在弹性布局里，hug 只用于弹性容器和文字，min/max 只配 fill）。
3. **渲染**：`--render` 时排版并绘制页面和组件，报文字溢出、越界、重叠和对比度问题。渲染问题只是提示，不让 check 失败。

警告可以像 lint 一样关掉：在元素前一行写 `<!-- smallpen-ignore 代码 -->`（多个代码用空格分开，`-` 和 `_` 都行）。它只作用于紧跟的那个元素自己（文字包括其中的字），不影响子元素；被关掉的地方也不计入 `repeated_raw_value` 的次数。App 写回时保留这行注释。错误不能关。

### 闸门：接受和回退

AI 直接改文件，可能一次改很多个，`check` 同时是闸门：

- 每次 check 通过（或 App 保存成功、`init` 建包），这时的文件就是**已接受版本**，存在包外的缓存里（文本全文，图片和字体按内容哈希存字节）。
- check 有错误时，逐个看改过的文件：不出错的改动照样接受，已接受版本随之更新；出错的文件标为 `rejected`，文件本身先不动。
- 错误出在没改过的文件里时（比如删了一个页面还在用的 Token），按 `tokens.css`、`index.html`、`components/`、`assets/`、页面的顺序找出是哪个改动引起的，只拒绝它。报错文件自己的改动只有在退回后它的错误确实变少时才算有问题。
- `check --revert` 把被拒绝的文件恢复成已接受版本，被拒绝的新文件删掉，然后重新检查。几个 AI 同时改一个包时，用 `--revert --file PATH` 只退回自己改的文件。
- 回退在包的写锁里进行，不会和 App 保存交错。还没有已接受版本时（包从没通过过 check），check 会说明无处可退。

每个问题一行：

```
pages/Tasks/Board.html:14:9 error unknown_token bg-brnd：没有 --color-brnd，最接近的是 --color-brand
```

`--json` 输出同样内容的结构化结果。有 error 时退出码非 0，warning 不影响退出码。

第一批问题代码：

| 层 | 代码 | 何时报 |
|---|---|---|
| 语法 | `html_parse_error` `css_parse_error` | 解析失败 |
| 语法 | `html_too_deep` | 元素嵌套超过 256 层（更深的部分不读，避免栈溢出） |
| 语法 | `unknown_element` `unknown_attribute` | 子集外的标签或属性 |
| 语法 | `inline_style_forbidden` `script_forbidden` | 写了 `style`、`<style>` 或 `<script>` |
| 语法 | `unknown_class` | 不在词汇表里 |
| 语法 | `invalid_literal` | 方括号里的值格式不对，或单位不是 px |
| 语法 | `unsupported_css_rule` `invalid_token_name` | tokens.css 里出现允许以外的规则，或变量名没有已知前缀 |
| 规则 | `unknown_token` | class 用的 Token 不存在，附最接近的名字 |
| 规则 | `token_type_mismatch` | 例如 `bg-` 用了 spacing Token |
| 规则 | `token_class_collision` | 两个 Token 生成同一个 class |
| 规则 | `token_alias_missing` `token_alias_cycle` `invalid_token_value` | 别名或值有问题 |
| 规则 | `unknown_theme_option` | index.html 的默认值指向不存在的选项 |
| 规则 | `duplicate_name` | 同级元素、页面或组件重名 |
| 规则 | `layout_required` | 写了 gap、padding、方向或对齐，却没写 `flex` |
| 规则 | `layout_not_in_app` | 尺寸组合是 App 不允许的：`w-full` 不在弹性或网格布局里；弹性行随内容宽度时子元素 `w-full`（列同理是 `h-full`）；随内容的方向上所有子元素都填满，这时它没有尺寸；`w-fit` 用在不能随内容的元素上 |
| 规则 | `invalid_size_limit` | `min-*`、`max-*` 用在不是 `w-full`/`h-full` 的元素上 |
| 规则 | `size_required` | 不能随内容的元素没写尺寸 |
| 规则 | `text_style_on_container` `text_outside_p` `empty_text` `invalid_text_size` | 文字类写在容器上、文字没放进 `<p>`、空文字、只给高度不给宽度 |
| 规则 | `page_only_element` | 组件里用了椭圆、分组或路径 |
| 规则 | `missing_name` `component_cycle` | 覆盖或变体里的元素没写 `data-name`；组件里放了自己的副本 |
| 规则 | `unknown_component` `unknown_prop` `invalid_prop_value` `unknown_part` `override_not_allowed` | 组件和实例的问题 |
| 规则 | `invalid_variant_rule` | `when` 用了不存在的属性或取值 |
| 规则 | `unknown_link_target` | 跳转目标页面不存在，附最接近的名字；目标页面没有这个平台的版本时跳到它的桌面版，不报错 |
| 规则 | `missing_asset` `font_not_declared` `unsupported_font_conversion` | 资源和字体的问题 |
| 警告 | `repeated_raw_value` | 同一个写死的值（间距、圆角、颜色、描边宽度、字号、阴影、不透明度；方括号和 Tailwind 刻度算同一个值）出现 3 处以上，每个值一条，附同值的 Token 供参考；值相等不等于意思相同，只在意思一样时改用 |
| 警告 | `typography_overridden` | 文字上的单写类替换了 `type-*` Token 的某一项 |
| 规则 | `not_in_app` | App 做不到的 CSS：省略号（`truncate`、`line-clamp-*`）、定宽文字加 `whitespace-nowrap` |
| 规则 | `conflicting_classes` | 互相矛盾的写法：`left`、`right` 和 `w-*` 同时写（CSS 会丢掉 `right`），或 `right`/`bottom` 和 `pin-*` 同时写 |
| 警告 | `part_named_by_text` | 变体规则或副本覆盖按文字找到的部件（没写 `data-name` 的 `<p>`），文字一改就找不到 |
| 警告 | `rule_has_no_effect` | 变体规则改的部件在它适用的每个变体里都隐藏，改动不显示；每个组件合成一条 |
| 警告 | `missing_theme_value` | 没有 `:root` 值的 Token 在同组某个选项里漏了，这个选项下会显示别的选项的值 |
| 警告 | `missing_translation` | 某个主题选项给了部分字符串、漏了这一条（默认选项除外），这个选项下显示 `:root` 的文字 |
| 警告 | `large_asset` | `assets/` 里的文件超过 10 MB，每次打开包都要读 |
| 渲染 | `clipped_by_parent` | `check --render`：外描边、居中描边或阴影超出了会裁剪内容的父画板 |
| 渲染 | `low_ui_contrast` | `check --render`：48px 以内只靠描边显示的控件（空心复选框、单选圈），描边和背景对比不到 3:1 |
| 渲染 | `font_render_fallback` `font_weight_substituted` | `check --render`：字体或字重缺失，用内置字体或最近的字重绘制并测量，每种合成一条 |

`check --render` 默认只在默认主题选项下检查，文字输出写明是哪些；`--all-themes` 检查所有组合，每条问题前写组合名。门控部分接受时输出 `accepted revision`（JSON 里是 `acceptedRevision`），`changes --since` 可以从它开始。`check` 的汇总行还写出有几个 Token 没被任何页面或组件用到（`token list --unused` 列出它们，可能是留给代码用的）。

## 12. CLI 变化

| | 命令 |
|---|---|
| 保留 | `check`、`view`、`export`、`validate`、`changes`、`project init`（生成空白包）、`help`、`version` |
| 删除 | `token`、`component`、`page`、`flow`、`canvas`、`asset`、`advanced` 的全部命令 |
| 改动 | `schema` 改为输出本规范的元素、属性和 class 词汇表；问题位置指向文件的行和列 |

## 13. 实现边界

- 只换存盘这一层。读取时把 HTML 和 CSS 编译成现有的内存模型；校验、投影、渲染、App 和写入批次都不变。代码在 `packages/core/src/html-format/`。
- 解析器是自己写的严格子集读取器：零依赖，Node、浏览器、Electron 通用，给出行列位置。同样内容下比 `JSON.parse` 快约 3 倍，比 parse5 快约 6 倍；文件只有原 JSON 的 13% 左右。
- 文本（页面、组件、`index.html`、`tokens.css`）整个读进内存。字体和图片只看 stat，哈希、尺寸存在按 stat 对应的缓存里，字节等渲染用到时才读。
- 进程内缓存：文件 stat 不变时，直接复用上次解码好的结果。
- 写入先在内存里完成：新状态编码成文件、再解码核对，通过后才原子地写盘；写盘后内存缓存直接换成新状态。只重写语义变了的文件，其他文件保留作者的排版；格式之外的文件从不删除。
- ID：文件里不存。读取时由名字推导；系统缓存里的对照表保证 App 改名或写回后 ID 不变。
- revision 是全部文本加素材内容哈希的哈希，任何人改文件都会变。`changes --since` 用缓存里的旧版本文件对比，所以直接改文件也能报出改动。

实测（100 页、约 1.2 万节点、1.2 MB HTML、一个 12 MB 字体）：冷启动约 300 ms，缓存命中约 95 ms，打开时不读字体字节。

## 14. 首版不包含（待确认）

| 内容 | 替代 |
|---|---|
| Foundation/Product 双包、远程库 | 单包 |
| 把页面上的元素直接做成组件（App 的 Create component） | 在 `components/*.html` 里定义组件；App 这样做时写回报错，不写盘 |
| Context、Scenario、Requirements | Context 用主题组代替；场景和需求放在包外文档 |
| Figma Draft 导入 | 无 |
| DTCG Token 文件、Token sets 的自由组合 | 一个选项一个块 |
| 组件属性的角色（configuration/state） | 无 |
| text-case、text-decoration、number、rotation、other 类型的 Token | 用 class 字面值 |
| 独立拖出的标尺参考线 | 未写入页面 |

## 15. 已定

1. App 写回第一期就做：App 保存时按标准格式重写改动了的文件。
2. 变体用「本体加改动块」。写回时先找多数变体共有的改动写成单属性规则，例外写成完整组合规则。
3. 第 14 节的删减清单照做，不兼容旧 JSON 包。
4. 名字就是身份；系统缓存的 ID 对照表让 App 里的改名不丢 ID。直接改文件改名，等于新建。
5. 主题组名和选项名用小写。

## 16. 进度

已完成：编解码、`check`、存储层切换（读写、revision、ID 对照表、修订快照、懒加载素材、进程缓存）、`project init`、`changes --since`；删除 CLI 写入命令、Draft 导入、远程库、Foundation/Product、Context/Scenario 的公开入口；测试夹具和示例包转成 HTML；help、schema 和 Skill 改成“改文件 → check”的流程；App 打开、编辑、写回 HTML 已在真实 App 里验证；库对话框改为说明“包是独立的”；CLI 里旧写命令的契约、帮助和 schema 主题已删除。测试 821 个全部通过。

已补上：多层填充、图片填充、多条描边、Grid 布局（轨道、跨度、对齐）、全部原型触发和动作（浮层、链接、动画、延时）、蒙版、描边/阴影/模糊的隐藏（App 的眼睛按钮）。App 里加第二层填充、把画板转成 Grid、编辑交互都能写回文件（已在真实 App 里验证）；App 里改过的阴影按 Penpot 原样存的记录也能写回。

已知限制：Penpot 渲染引擎画图片填充时不处理它的透明度，透明度存进了文件和 App，但 PNG 里图片按不透明画；文字的填充、`<svg>` 路径的填充和描边仍是一层；`relative-to` 只用于页面里的元素。
