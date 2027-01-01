# 剪贴簿插件：从查询历史到粘贴

**ZTools 宿主管理剪贴板历史，插件负责查询、展示和回写。** 在插件里找一条记录的去向，先看它来自历史页还是收藏页：单条历史可以凭 ID 写回，收藏和多选需要从当前记录构造内容。`search_clipbook_history` 是另一条直接查询宿主的入口。

适用版本：[剪贴簿 1.0.0](../src-ztools/plugin.json) · [界面与源码导览](guide/index.html) · [派生基线 `77614845`](https://github.com/sunjl7/ZTools-plugins/tree/77614845a58aa020ee6c3ff1f9e0fab6ca581f74/plugins/clipboard)（`clipboard` 插件 1.3.5）

## 1. 模块分工

> [原结构图](architecture.png)保留了 `clipboard` 1.3.5 的端口 5178 和工具名 `search_history`。剪贴簿使用 5179 和 `search_clipbook_history`，当前模块分工见下表。

<details>
<summary>展开查看 clipboard 1.3.5 的模块结构</summary>

![旧版模块结构图，展示 Vue 页面、预加载脚本和宿主接口的关系](architecture.png)

</details>

| 从哪里读 | 负责什么 | 下一步看哪里 |
| --- | --- | --- |
| [plugin.json](../src-ztools/plugin.json) | 声明指令「剪贴簿」和 `clipbook`、页面入口、预加载脚本、MCP 工具 `search_clipbook_history` 的参数与返回结构 | [vite.config.js](../vite.config.js) 只构建页面；分发完整的 `src-ztools/` |
| [main.js](../src/main.js) → [App.vue](../src/App.vue) | 挂载 Vue，持有 `activeTab`、`searchText`、偏好与弹窗状态，连接宿主事件和各模块 | 从 `onMounted` 看启动，从 `doReload` 看刷新，从 `writeClipboardItems` 看回写 |
| [ClipboardList.vue](../src/components/ClipboardList.vue) | 两种布局共用滚动容器、记录和选区；向上发出选择、双击、翻页和收藏排序事件 | [单行摘要](../src/components/RecordSummary.vue) · [滚动位置](../src/composables/useListLayout.js) |
| [RecordPreview.vue](../src/components/RecordPreview.vue) | 紧凑列表的空格弹窗和分栏右侧共用活动记录详情 | [TextItem](../src/components/items/TextItem.vue) · [ImageItem](../src/components/items/ImageItem.vue) · [FileItem](../src/components/items/FileItem.vue) |
| [useClipboardData](../src/composables/useClipboardData.js) → [useSelection](../src/composables/useSelection.js) | 前者提供当前列表，后者从列表中维护有序选区，通过注入的回调请求写入或删除 | [useClipboardActions](../src/composables/useClipboardActions.js) 处理写回、删除历史和失败提示，[clipboardPayload.js](../src/utils/clipboardPayload.js) 决定内容格式 |
| [useClipboardChanges](../src/composables/useClipboardChanges.js) | 合并通知、删除和清空产生的刷新，决定何时提示手动更新 | `refreshHistory` 负责原位更新，`writeBlocked` 保护写回 |
| [useSearchInput](../src/composables/useSearchInput.js) | 每个页面只设置一次宿主输入回调，协调清空、聚焦和取消 | [App.vue](../src/App.vue) 处理进出事件、设置弹窗和 Ctrl / ⌘ + F |
| [useFavorites](../src/composables/useFavorites.js) | 持有 `favorites` 数组，将带备注的记录快照保存到 `db.promises` | [useFavoriteDialog](../src/composables/useFavoriteDialog.js) 处理备注确认 |
| [preload.js](../src-ztools/preload/preload.js) | 在 Electron 预加载环境注册 `search_clipbook_history`，提供动作、布局、历史与动画偏好，并暴露图片大小读取与图片比较接口 | [动作偏好](../src-ztools/preload/action-preferences.js)、[布局偏好](../src-ztools/preload/view-preferences.js)、[置顶 ID、清理规则和动画档位](../src-ztools/preload/history-preferences.js)各用独立的 `dbStorage` 键 |

## 2. 主流程：启动、刷新与回写

> [原流程图](flow.png)记录的是 `clipboard` 1.3.5。剪贴簿已支持收藏页本地关键词过滤和多选文本自定义分隔符，详见第 3、4 节。

<details>
<summary>展开查看 clipboard 1.3.5 的查询与回写流程</summary>

![旧版查询和回写流程，展示单条历史与多选写入的分支](flow.png)

</details>

### 首次挂载和再次进入有什么区别？

```mermaid
sequenceDiagram
    participant Z as ZTools 宿主
    participant P as preload.js
    participant A as App.vue
    participant D as useClipboardData
    Z->>P: 加载预加载脚本
    P->>P: 暴露偏好接口，注册 search_clipbook_history
    Z->>A: 加载页面，main.js 挂载应用
    A->>P: 读取双击、回车和布局偏好
    A->>Z: 注册退出、进入事件
    A->>Z: loadFavorites 读取收藏文档
    Z-->>A: 初始化 favorites
    A->>Z: 注册变更通知
    A->>D: reload 启动首屏查询
    D->>Z: getHistory 第 1 页
    A->>Z: 设置搜索框并在首次进入时聚焦
    Note over A,Z: 宿主可能在读取收藏期间就已回放首次进入
    Z-->>A: onPluginEnter 再次进入
    A->>P: 重读偏好
    A->>D: 清空关键词并重新查询；无关键词且历史待更新时原位刷新
    A->>Z: 清空宿主搜索框，必要时补一次聚焦
```

- **首次挂载**时从数据库读取收藏。页面先注册进出事件，避免在等待数据库时漏掉退出。ZTools 3.3.0 对 `onPluginEnter` 和 `setSubInput` 都用后注册的回调覆盖前一个，并可异步回放一次进入事件。preload 不注册页面事件。挂载与首次进入共用查询和输入注册；`setSubInput` 关闭自动聚焦，首次进入事件缺失时，注册完成后等 80 ms 补一次聚焦。
- **再次进入**保留分类，清空关键词并刷新列表，沿用内存中的收藏。3.3.0 的 `setSubInputValue('')` 会回送空值并聚焦；重复值不触发搜索，未确认或焦点仍在插件页面时显式聚焦。新输入、新的聚焦请求、退出或卸载会使旧请求失效。执行时有弹窗则跳过聚焦。`onPluginOut` 还会关闭设置和预览、取消待发搜索并使在途查询失效；卸载时移除页面的键盘、输入法、失焦和点击监听。
- **日志隐私**：3.3.0 的宿主脚本在调用插件回调前已将进入参数和输入对象交给 `console.log`，单看 `console-message` 可能只有 `[object Object]`。插件 preload 限于当前窗口，对「插件进入参数」「子输入框变化」「插件设置子输入框值」三条日志仅传递事件名，其余日志照常转发。宿主升级后需复核标签和 DevTools 对象预览；宿主主进程及其他窗口的日志由宿主管理。

## 3. 查询：怎样得到当前列表？

入口：[scheduleSearch / reload](../src/composables/useClipboardData.js) · [分页常量](../src/constants/index.js) · [checkLoadMore](../src/components/ClipboardList.vue)

```mermaid
flowchart TD
    R["刷新：递增 generation<br/>清列表，页码归 1"] --> T{"收藏页？"}
    T -->|是| F["本地筛选 favorites 数组<br/>关键词、分组、标签和快捷模板"]
    T -->|否| D{"输入新关键词？"}
    D -->|是| W["等待 80 毫秒<br/>再次输入则重新计时"]
    W --> Q["getHistory 每页 20 条<br/>传入关键词和可选类型"]
    D -->|清空、切分类或刷新| Q
    L["追加：当前空闲、未暂停<br/>且 hasMore 为真"] --> Q
    Q --> G{"仍是本轮请求？"}
    G -->|否| X["丢弃响应<br/>不改新请求的加载状态"]
    G -->|成功| M["按宿主类型及本地分类筛选<br/>追加命中并推进原始页码"]
    G -->|失败| P["暂停，保留结果与下一页页码"]
    M --> V["filteredData 驱动<br/>渲染和选区同步"]
    M --> E{"还有下一页？"}
    E -->|有| H{"代码或链接？"}
    H -->|否且本页无匹配| Q
    H -->|是且视口未满| B{"本轮已读 3 页？"}
    B -->|否| Q
    B -->|是| P
    P -->|第一页重试| R
    P -->|翻页重试或继续查找| L
    E -->|未确认的空首页| U["本次未读取到记录"]
    U -->|重试| R
    F --> V
```

**输入合并。** `App.vue` 同步监听关键词和分类。相同值不会触发监听器。历史页输入新词时立即清选区、重置分页、清列表并显示更新状态；`scheduleSearch` 只延迟向宿主发出查询。等待期间的剪贴板通知合并到这次查询。清空关键词和切换分类调用 `reload`，取消计时并立即查询。

**请求隔离。** `generation` 在输入变化时就递增。假如「文本」的追加请求在新搜索等待的 80 毫秒内返回，旧响应会在 `await getHistory` 后被丢弃，旧请求的 `finally` 也不能关闭新请求的加载状态。已发出的宿主请求仍可能完成。

**翻页依据。** 「全部」不传类型，「代码」「链接」传 `{ type: 'text' }`，其余历史分类传同名类型。页面对返回项再次过滤，用原始页计算 `hasMore = result.items.length > 0 && page * PAGE_SIZE < result.total`。普通分类在列表距底部不超过 100 px 时自动补页。

**读取失败。** 每个原始页先检查 `success: false`、`ok: false`、非空 `error`、`items` 数组、记录类型及 `total` 与页码的一致性。失败返回、同步抛错和异步拒绝均暂停读取，不推进页码或提交半页数据。首屏显示「读取剪贴板历史失败」，已有记录时在列表底部显示「加载更多记录失败」。点「重试」沿用分类和关键词，第一页重新查询，翻页从失败页继续。页面不输出异常详情；预加载脚本已去掉打印输入和进入参数的调试代码，搜索框由 `App.vue` 注册。

**空结果。** ZTools 3.3.0 的 `clipboard:get-history` 在内部异常时也可能返回 `{ items: [], total: 0, page, pageSize }`。第一页没有明确的成功标记时，插件无法区分这种响应与真实空结果，显示「本次未读取到记录」和「重试」。明确成功的空结果或非空原始页筛选后零命中，按原有空状态展示。翻页只在前一页声明仍有记录时发生，意外空页按失败处理。

**代码和链接。** [getTextCategory](../src/utils/classifyText.js) 只读文本原文，以对象为键缓存结果。最多读取前 2,048 个 UTF-16 码元，跳过空行与常见注释行后检查前 12 行的单行语法、多行声明和组合特征。URL 和 JSON 只验证长度上限内的完整候选。筛选和展示复用同一结果，保留 `type: 'text'` 与原始 `content`。列表渲染命中后通过 `needsMore()` 检查可视区，每轮最多读 3 个普通页。仍未填满且有后续页时，`pauseReason` 为 `limit`；请求失败时为 `error`。两种状态均阻止自动翻页，手动恢复从 `nextPage` 开始。仅确认遍历完毕且零命中时才提示切回「文本」，保留关键词。

**置顶。** `clipbook-pinned-ids` 只保存 ID，最近置顶的在前。首屏缺少置顶项时，按相同的关键词与类型额外分批查找匹配 ID，合并到首页，并在普通分页中去重。收藏列表沿用自己的排序，收藏快照不保存置顶状态。

**例子：旧宿主忽略类型。** 共有 41 条记录，前 20 条是图片、接着 20 条是文件、第 41 条才是文本。打开「文本」时，同一次查询依次请求第 1、2、3 页，最终只显示第 41 条并停止。这个场景见 [useClipboardData.test.js](../tests/useClipboardData.test.js)。

**收藏页例外。** 直接使用 `favorites` 数组并在本地过滤，跳过历史查询与分页。过滤覆盖备注、正文、分组、标签与文件名，并可按分组、标签和「快捷模板」开关缩小范围。输入非空关键词会重置选区；剪贴板变化不影响收藏页。

### 后台通知与原位刷新

`App.vue` 在挂载时注册一次 `clipboard.onChange`。收到通知即暂停历史写回和翻页，作废在途补页。待发搜索会读取最新历史，收藏页忽略通知；离开后只标记待更新，无关键词且已有历史时，重进会原位同步。切换分类、修改关键词、离开或卸载都会取消定时器并作废旧响应。

- **顶部空闲**：最后一次通知后等 120 毫秒，只读第 1 页。通知到达、计时结束和提交结果前都检查操作状态。期间开始滚动、多选、搜索、预览、选中文字或打开菜单及弹窗时，保留列表，底栏提示手动刷新。读到新通知或首屏不足以确认选区时也保留原列表。
- **手动刷新**：`refreshHistory` 沿用关键词、分类和原始页大小，在旧列表之外重读已浏览的页。若选区或视口末行移到后页，按总数增长量向后补读至少一页。成功后一次替换数据，失败则保留原列表，提示重试。列表顶部继续显示最新记录；向下滚动后由 `useListLayout` 按首个可见 ID 及行内偏移恢复位置，首行被删则参考下一条仍存在的记录。底部遵循浏览器可滚动范围。
- **删除或清空**：`mutate` 等待操作全部结束，合并操作期间和随后 120 毫秒内的通知。宿主未发通知时也主动同步一次。一次刷新可能要重读多个已浏览的原始页。

## 4. 从选区到复制或粘贴

### 选了哪些记录，按什么顺序写？

[useSelection](../src/composables/useSelection.js) 用 `activeItem` 记录活动项、`selectionAnchor` 记录范围起点、`selectedItemSet` 保留选择顺序。新查询默认选中首条。历史原位刷新时按唯一 ID、类型及内容恢复选区和两个锚点。选中记录失效时保留有效勾选，提示重新选择，阻止首条或剩余子集被误贴。收藏仍按对象引用维护，重排后仍按原选择顺序写入。

[ClipboardList.vue](../src/components/ClipboardList.vue) 用 `v-memo` 复用未变化行的虚拟节点。`selectionOrder` 按记录对象查找，未选中返回 `undefined`，单选返回 `0`，多选返回从 `1` 开始的编号。行依赖包含记录对象、下标、活动与选择状态、分类、悬停和拖拽状态。新增行内动态绑定时需同步检查这些依赖，尤其是同 ID 替换和收藏重排。

| 操作 | 对选区或动作的影响 |
| --- | --- |
| Ctrl/Cmd + 单击、复选框 | 同类记录按点击顺序加入或移除；改选其他类型时转为单选 |
| Shift + 单击或上下方向键 | 从锚点向目标遍历，只取同类记录；反向选择会反向写入。单击异类目标时改为单选 |
| Ctrl/Cmd + A | 只选已加载的同类记录，活动项排第一，其余按列表顺序 |
| Ctrl/Cmd + C | 有原生文字选区或焦点位于可编辑控件时，交给[原生复制](../src/utils/nativeCopy.js)；否则代码弹窗复制当前记录，列表及分栏复制已选记录 |
| 双击、Enter | 分别读取 `doubleClick`、`enter`。只有 `copy` 使 `shouldPaste = false`，缺省为粘贴。列表忽略按钮和输入框的双击 |
| [底栏](../src/components/SideBar.vue)复制、粘贴 | 显式传 `false`、`true`，不受双击和回车偏好影响 |

**防止误贴。** 搜索等待和首批查询期间，`writeClipboardItems` 拒绝写入，底栏复制和粘贴按钮禁用。此时的回车不会排队，按住回车产生的重复事件也不执行列表动作。输入法组合期间、`isComposing` 为真或键码为 229 时，列表将按键留给输入法。新结果就绪后，重新按回车才执行当前偏好。滚动追加不影响已有选区的操作。

打开预览、设置、收藏、删除或清空对话框时，`App.vue` 暂停列表全局快捷键。动作设置保存在 `dbStorage` 的 `clipbook-action-preferences`；打开设置时重读，保存单项时先读最新值，以保留另一项偏好。

**快捷键跳转。** `App.vue` 的 `openHotkeySetting` 调用 `redirectHotKeySetting('clipbook/剪贴簿')` 预选本插件指令；无法直接打开时提示用户在 ZTools 的「快捷键」中选择「剪贴簿」。

**记录时间。** [useRecordTime](../src/composables/useRecordTime.js) 让列表与详情共享同一个时钟，进入时同步、本地零点更新、退出时暂停。历史和收藏均按原始 `timestamp` 计算，缺失时使用 `favoriteTime`，忽略旧收藏保存的相对时间文字。对比本地年月日，当天显示时分，前一天显示「一天前」，相差 2～6 天显示对应天数，相差至少 7 天显示月日。

**悬停预览。** `clipbook-view-preferences.hoverPreview` 默认关闭。分栏中 `App.vue` 临时使用 `hoveredRecord` 展示详情；`useSelection` 仍管理活动项、选区和写回顺序。移出记录、按键、切换布局、打开菜单或失焦时清除悬停状态。

**切换预览。** [RecordPreview.vue](../src/components/RecordPreview.vue) 和 [TextItem.vue](../src/components/items/TextItem.vue) 在渲染前重置自动换行和代码段号。等 Vue 通过 `nextTick` 完成列表、预览和底栏更新后，再将正文和代码块滚回左上角，避免在增删选择编号与更新正文之间触发布局。长文本和文件列表仍按记录保留展开状态。

**图片预览。** [RecordPreview.vue](../src/components/RecordPreview.vue) 在所有类型的预览底部展示来源应用（缺失时使用应用标识）和时间。[ImageItem.vue](../src/components/items/ImageItem.vue) 展示保存文件的扩展名和解码后的像素尺寸。预览时才通过 `window.clipbookImageSize` 读取本地文件的字节数；切换图片后丢弃旧请求的结果。无法读取时沿用 `resolution` 和 `preview` 中的大小。ZTools 3.3.0 将图片转为 PNG 保存，历史接口未提供原网页地址或转换前的格式。

**代码预览。** [TextItem.vue](../src/components/items/TextItem.vue) 保存已访问段的起点，调用 [createCodeSegment](../src/utils/textPreview.js) 读取当前段，最多 200 行或 16,384 个 UTF-16 码元。下一段从当前起点加上本段长度开始，保留换行且不拆开 CRLF 或代理对。换记录时重置段号和滚动。「复制整条」及代码弹窗内无文字选区的复制快捷键通过 `copy-item` 调用 `writeClipboardItems([item], false)`，保留列表多选状态。

[主题色和分类顺序](../src/composables/useAppearance.js)通过 preload 分别读写 `clipbook-theme-color` 和 `clipbook-tab-order`。切换、排序和快捷键共用当前标签列表。重读时忽略失效标签，新增标签按默认顺序追加。

[布局状态](../src/composables/useViewPreferences.js)区分保存的 `layout` 和实际显示的 `split`。仅主动选择写入 `clipbook-view-preferences`。[分隔线](../src/components/SplitHandle.vue)拖动时实时调整左栏，松开时保存 `splitPercent`（30～65，默认 40）。根容器宽度低于 720 px 时临时显示紧凑列表；重进插件或打开设置重读偏好，保存失败的选择保留到下次进入。布局变化不会调用 `doReload()`。列表在行高变化前记住首行、偏移比例和活动项可见性，更新后恢复位置。仅当记录未填满视口时因布局补页，暂停和重试仍由原查询控制。

### 何时按 ID 写，何时重建内容？

`executeSelected` 把记录和 `shouldPaste` 交给 [App.vue 的 writeClipboardItems](../src/App.vue)。空选区直接返回。多选先检查 [ZTools 版本](../src/utils/appVersion.js)：支持 `3.0.2` 正式版、该版本的 beta 和 rc，以及更高的基础版本；不满足条件或解析失败时提示升级并停止。

| 选择 | 宿主调用 | 内容来源 |
| --- | --- | --- |
| 非收藏页的单条记录 | `clipboard.write(id, shouldPaste)` | 宿主按历史 ID 取回原记录 |
| 单条收藏文本或多条文本 | `clipboard.writeContent(payload, shouldPaste)` | `type: 'text'`，多条按选区顺序拼接 `content`，默认换行，也可选空格、逗号或自定义分隔符 |
| 单张收藏图片 | 同上 | `type: 'image'`，优先取 `imagePath`，缺失时回退到去掉 `file://` 前缀的 `content` |
| 多张图片、单条收藏文件或多条文件 | 同上 | `type: 'file'`，展开路径并按首次出现顺序去重 |

例如在「文本」中先选「乙」，再按 Ctrl 选「甲」，保留默认换行分隔符时，按 Ctrl+C 会调用 `writeContent({ type: 'text', content: '乙\n甲' }, false)`。只选「乙」且保留默认回车设置时，Enter 调用 `write(乙的历史ID, true)`。

[buildClipboardPayload](../src/utils/clipboardPayload.js) 对混合类型或无法构造的内容返回 `null`，页面提示并停止写入。仅含摘要时提示单独复制原记录。[useClipboardActions](../src/composables/useClipboardActions.js) 每次写回最多调用一个接口一次。宿主返回 `true` 或 `{ success: true }` 才算成功，`ok: false` 或非空 `error` 优先判为失败。

**失败处理。** 同步异常、异步拒绝或缺少成功确认时，列表或模态预览内显示 4 秒固定提示（`role="alert"`），不记录宿主错误、返回值或写入内容。提示不抢焦点，不重载列表，也不回滚用户随后改变的选区。再次操作、切分类、改搜索词、离开或卸载时取消提示及旧请求的反馈。定时器只清除提示；例如 `write(乙的历史ID, true)` 返回 `false` 后会提示先检查目标窗口，不再调用 `write` 或改用 `writeContent`。按住回车产生的重复事件不会触发列表或底栏按钮再次写入。

## 5. 收藏保存、回滚与删除

历史页的[右键菜单](../src/composables/useContextMenu.js)可打开[收藏弹窗](../src/components/FavoriteDialog.vue)。确认时只对提交的备注去掉首尾空白，在显示模型上增加 `remark`、`favoriteTime`，插入数组头部。图片和文件保存的是路径信息，收藏操作不会另存一份文件。

[useFavoriteDialog](../src/composables/useFavoriteDialog.js) 保留输入原文，保存中锁定输入、提交和关闭。失败时显示错误并将焦点放回备注框，可修改后点击「重试」或按回车。保存成功或主动取消时清空弹窗，旧请求不能关闭后来打开的弹窗。

```mermaid
flowchart TD
    A["新增、删除或移动收藏"] --> B["按版本登记变更<br/>立即更新 favorites"]
    B --> C["串行出队：在最近成功的列表上<br/>只应用当前版本"]
    C --> D["生成快照并读取最新 _rev"]
    D --> E["put 写入 _id、_rev 和快照"]
    E -->|明确成功| H["记住本次成功的列表"]
    D -->|失败| F["从最近成功的列表重新应用后续待保存变更"]
    E -->|失败或结果不明确| F
    F --> G["用 splice 原位恢复界面列表"]
```

[useFavorites](../src/composables/useFavorites.js) 在当前实例内用 `saveQueue` 串行写 `clipbook_favorites`。`put` 需返回 `true`、`{ ok: true }` 或 `{ success: true }`，且无明确失败标记。异常、错误返回和缺少成功确认都会使本次保存返回 `false`。读取无文档时可首次创建。每次写入结束后从 `pending` 移除对应版本，失败不阻塞后续写入。

例如连续新增甲、乙时，如果甲失败，乙的快照从上次成功的列表生成，里面不会有甲。原数组引用保持不变。删除和排序按收藏对象定位，即使甲、乙来自同一条历史，回滚也不会混淆两条收藏。此队列只协调当前插件实例内的操作。

| 入口 | 实际修改的数据 |
| --- | --- |
| 历史页右键删除或 Delete | 确认后通过一次 `changes.mutate` 调用 `deleteHistory`，按 ID 并发调用 `clipboard.delete`，用 `Promise.allSettled` 等待整批完成 |
| 收藏页 Delete / 行内删除按钮 | 前者先确认，后者直接按索引删除；均只修改收藏文档 |
| 底栏按时间清理 | [CleanupDialog](../src/components/CleanupDialog.vue) 预览数量，确认时重新核对 ID 和时间戳，仅删除预览范围内仍符合条件的记录 |
| 设置 → 历史记录 | [useHistoryCleanup](../src/composables/useHistoryCleanup.js) 读取 `clipbook-retention`，按天数和数量后台清理，0 表示关闭该限制 |

**清理范围。** [historyCleanup](../src/utils/historyCleanup.js) 每页读取 200 条全分类历史，仅暂存 ID、时间戳和图片路径。跳过置顶、收藏、收藏共用图片、时间无效的记录；总数变化、缺页、重复 ID 或保护信息读取失败时放弃本轮。完整读取后每批最多删除 20 条，每批重读保护信息，整轮共用一次 `changes.mutate`。自动检查合并 1.5 秒内的通知，并在插件驻留时每 15 分钟复查。

**删除结果。** ZTools 3.3.0 的 `clipboard:delete` 返回 `{ success: boolean }`，旧版文档约定为布尔值。删除与写回复用同一成功判定。同步抛错、异步拒绝、明确失败或缺少成功确认，各计为一次失败。整批结束后，有失败才显示 4 秒提示，例如「有 2 条记录删除失败。」提示和插件日志均不输出记录、ID 或宿主错误。刷新由 `mutate` 统一调度；刷新失败可在底栏重试读取，不会再次删除。

### 宿主限制与插件清理规则

**Windows 版 ZTools 3.3.0 与剪贴簿 1.0.0，各自独立清理。** 插件的[默认规则](../src-ztools/preload/history-preferences.js)是 `{ days: 0, limit: 0 }`，两项都关闭。启用后，插件先排除受保护记录，再去除过期项、保留最新的指定条数。插件只能删除宿主仍保留的历史；设置保留 2,000 条也无法突破宿主的 1,000 条上限。

| 宿主配置 | 默认值 | 何时检查、清理什么 |
| --- | ---: | --- |
| `retentionDays` | 180 天 | 每次保存历史后，先删除早于当前时间减去 180 × 24 小时的记录。可在「通用设置 → 剪贴板历史保存天数」调整，键为 `settings-general.clipboardRetentionDays`。修改后下次保存才检查。 |
| `maxItems` | 1,000 条 | 过期清理后，文本、图片、文件合计仍超限时，按时间从旧到新删除多出的记录。两种历史清理都会尝试一并删除对应的 PNG 文件。 |
| `maxImageSize` | 10 MiB | 按 `toPNG()` 的字节数判断。超过 10,485,760 字节时仍会保存带「过大未保存」摘要的历史，占一条，缺少 `imagePath`。 |
| `maxTotalImageSize` | 500 MiB | 写入合格图片**之前**，合计已有图片历史所引用、可读取大小的文件。超过 524,288,000 字节才触发，按记录时间从旧到新删除图片文件至 ≤ 400 MiB（80%），再写新图。此过程保留历史记录和路径。 |

**置顶和收藏的边界。** 宿主把这些历史照常计入条数与天数，也会清理其图片。置顶只存 ID；收藏另存记录快照，文字可保留原文，图片只保留路径和详情。图片文件消失后，历史或收藏仍可能显示摘要。`getStatus().imageCount` 统计带路径的图片记录数，不能用来判断文件是否存在。

#### 隔离复验（2027-01-01）

用 Node 22.22.0 从本机 3.3.0 的 `app.asar` 加载 `ClipboardManager`、`ClipboardAPI` 及 LMDB 存储实现。每组使用独立的临时库和图片目录，替代系统监听、剪贴板输入、时钟和 IPC 传输。向 `handleClipboardChange()` 提供合成文本、文件列表和定长 PNG，实际执行保存、查询与删除，对照 `getHistory()`、`getStatus()` 和磁盘文件。验证范围为服务逻辑，不含系统复制、原图转码或桌面端到端流程。结束后移除测试数据。

| 输入 | 实测结果 |
| --- | --- |
| 以保存时刻为基准，记录分别刚满 180 天、超过 1 毫秒 | 前者保留，后者连同 PNG 删除。将天数改为 7 后，已有记录到下次保存才被清理；临时库预设 7 天时启动也按 7 天执行。 |
| 1,000 条混合历史，最旧三条依次为置顶且收藏的图片、收藏文字、置顶文件 | 插件识别 997 条普通记录。再逐条写入 3 条，宿主每次均保留 1,000 条，依次淘汰前三条并删除 PNG。收藏文字仍在，图片收藏指向已删除的文件。 |
| 单张 PNG 分别为 10 MiB 和 10 MiB + 1 字节 | 共 2 条历史、1 个文件。后者摘要显示「过大未保存 (10.00MB)」，显示值经过舍入。 |
| 50 张各 10 MiB，再加 1 张 10 MiB，随后写入文字、超大图片，最后写入 1 MiB 图片 | 500 → 510 MiB，文字和超大图片均未触发回收。最后一次写入前删除最旧 11 个文件（含置顶收藏图），510 → 400 → 401 MiB。52 条带路径的图片历史仍在，磁盘有 41 张。 |
| 插件对 6 条历史启用「7 天、最多 2 条」，其中有旧置顶和旧收藏图 | 默认保留 6 条；启用后剩最新 2 条普通记录和 2 条受保护记录。插件删除普通图片历史时对应 PNG 一并删除。改为「0 天、2,000 条」后宿主配置未变，推进时钟再保存，宿主仍删除过期的置顶和收藏对应历史。 |

## 6. 工具查询与页面查询的差异

[search_clipbook_history 的参数及返回结构](../src-ztools/plugin.json)由清单声明，[preload.js](../src-ztools/preload/preload.js) 实现。调用工具不依赖 Vue 的当前分类、选区或收藏数组。

```mermaid
flowchart TD
    A["规范化查询参数<br/>将 files 转为 file"] --> B["getHistory 每页 100 条"]
    B --> C["累计匹配数<br/>最多保留 limit 条"]
    C --> D{"不限类型或<br/>回传类型匹配？"}
    D -->|是| E["直接采用 result.total"]
    D -->|否| F{"原始页非空<br/>且还有下一页？"}
    F -->|是| B
    F -->|否| G["采用逐页累计的匹配数"]
    E --> H["映射已保留记录<br/>返回 items 和 total"]
    G --> H
```

比如 `search_clipbook_history({ query: '合同', type: 'files', limit: 2 })` 向宿主传 `type: 'file'`。若匹配 17 条，结果最多带回 2 条，`total` 为 17。`limit` 默认 10、范围 1–100；旧宿主未确认分类时，拿够 2 条后还要继续扫描以统计总数。页面只需拿到可展示的一批记录，后续由滚动触发。

| 宿主记录 | 页面显示模型 | 工具输出 |
| --- | --- | --- |
| `text` | `content` 保存原文；只有 `preview` 的记录仅显示摘要，可单条按 ID 写回，不参与分类、收藏或合并。[普通文本折叠预览](../src/utils/textPreview.js)最多 1000 个 UTF-16 码元、8 行。代码详情分段读取 | `text` 最多 5000 个 UTF-16 码元，`size` 为截断前长度 |
| `image` | `imagePath` 用于回写，`content` 为本地图片 URL，`size` 表示分辨率 | `image` 是本地路径，`size` 是 `fs.stat` 读取的字节数，读取失败时可缺失 |
| `file` | `files[]` 保留路径和 `exists`，旧单文件格式可补成数组 | 类型为 `files`，每条最多 20 项，子项字段为 `exist`，`size` 为原始项数；仅识别 `item.files` 数组 |

## 7. 改动时如何验证

在 `plugins/clipbook/` 下使用 Node `^20.19.0` 或 `>=22.12.0`。`npm test` 运行单元测试，`npm run build` 验证页面构建。两者都不启动真实宿主。

| 关注点 | 建议先看的验证用例 |
| --- | --- |
| 搜索框注册、聚焦、退出取消与日志参数 | [useSearchInput.test.js](../tests/useSearchInput.test.js) · [preload.test.js](../tests/preload.test.js) · [Electron 测试](../tests/e2e/plugin.spec.js) |
| 文本识别、分类分页、过期响应和原文保留 | [classifyText.test.js](../tests/classifyText.test.js) · [useClipboardData.test.js](../tests/useClipboardData.test.js) |
| 后台通知合并、延迟刷新和删除批次 | [useClipboardChanges.test.js](../tests/useClipboardChanges.test.js) · [模拟宿主测试](../tests/layout.smoke.js) |
| 写回与删除结果、失败数量及日志隐私 | [useClipboardActions.test.js](../tests/useClipboardActions.test.js) · [Electron 测试](../tests/e2e/plugin.spec.js) |
| 收藏失败回滚、连续保存和备注重试 | [useFavorites.test.js](../tests/useFavorites.test.js) · [模拟宿主测试](../tests/layout.smoke.js) |
| 快捷键、选区顺序、原生复制 | [useSelection.test.js](../tests/useSelection.test.js) · [nativeCopy.test.js](../tests/nativeCopy.test.js) |
| 布局切换、滚动、窄窗与存储异常 | [useListLayout.test.js](../tests/useListLayout.test.js) · [viewPreferences.test.js](../tests/viewPreferences.test.js) · 构建后用 Chrome 运行 [node --test tests/layout.smoke.js](../tests/layout.smoke.js) |
| 合并格式、版本门槛、偏好、预览 | [clipboardPayload](../tests/clipboardPayload.test.js) · [appVersion](../tests/appVersion.test.js) · [actionPreferences](../tests/actionPreferences.test.js) · [textPreview](../tests/textPreview.test.js) |
| 生产入口、预加载脚本、宿主搜索框连续输入和模拟输入法确认 | [plugin.spec.js](../tests/e2e/plugin.spec.js)：设置 `ZTOOLS_E2E_EXECUTABLE_PATH` 后运行 `npm run test:e2e`，详见 [开发说明](../README.md) |

现有单测未单独覆盖 `search_clipbook_history` 的跨页计数。修改该逻辑时，建议模拟旧宿主返回多页混合结果且 `limit` 很小的情况。
