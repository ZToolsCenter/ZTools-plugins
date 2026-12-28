<script setup lang="ts">
import UiIcon from '../components/UiIcon.vue'

const emit = defineEmits<{ settings: []; preferences: []; guide: [] }>()
const modifier = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'
</script>

<template>
  <div class="faq" aria-label="常见问题" role="region">
    <h2 class="fp-heading">图片与识别</h2>
    <section class="fp-sheet">
      <details open>
        <summary>Windows 上拖入图片时，为什么会出现禁止符号？<UiIcon name="down" /></summary>
        <div class="answer">
          <p>如果 ZTools 始终以管理员身份运行，而文件资源管理器以普通权限运行，Windows 可能会拦截从资源管理器拖入的图片。</p>
          <ol>
            <li>右键单击 ZTools 的程序文件，打开「属性」中的「兼容性」。</li>
            <li>取消勾选「以管理员身份运行此程序」。如果选项是灰色的，或已经取消勾选，请再检查「更改所有用户的设置」。</li>
            <li>保存设置，完全退出 ZTools，再以普通权限重新启动，回到「识别」页试着拖入图片。</li>
          </ol>
          <p>急着识别时，可以点「选择图片」，或复制图片后按 <kbd>Ctrl</kbd> + <kbd>V</kbd> 粘贴。</p>
        </div>
      </details>
      <details>
        <summary>文字能识别，为什么公式还提示要下载引擎？<UiIcon name="down" /></summary>
        <div class="answer">
          <p>本机识别有多套引擎。文字和表格可选微信 OCR 或 RapidOCR，公式需要单独下载 LaTeX 引擎。在「服务管理」中下载所需引擎，显示「已安装」后，回到「识别」页在「识别方式」中选择对应引擎。</p>
          <button class="fp-btn" @click="emit('settings')">打开服务管理</button>
        </div>
      </details>
      <details>
        <summary>识别时，图片会上传到哪里？<UiIcon name="down" /></summary>
        <div class="answer">
          <p>「本机识别」在电脑上处理图片。图片含有敏感信息时，建议选这种方式。</p>
          <p>「AI 识别」会把图片交给所选视觉模型。开启图床后，图片会先上传到 img.scdn.io，持有链接的人可能查看图片。如果启用了备用图床，主图床上传失败时还会尝试 Litterbox。</p>
          <p>在「服务管理」的「图片传输」中关闭图床后，图片仍会直接发送给视觉模型。</p>
          <button class="fp-btn" @click="emit('settings')">打开服务管理</button>
        </div>
      </details>
      <details>
        <summary>AI 识别提示「尚未配置视觉模型」，该怎么设置？<UiIcon name="down" /></summary>
        <div class="answer">
          <p>先在 ZTools 设置中添加支持图片输入的模型。回到插件，打开「服务管理」，点「AI 识别」旁的「配置」，选择视觉模型并保存。文字、公式和表格共用这个模型。</p>
          <button class="fp-btn" @click="emit('settings')">打开服务管理</button>
        </div>
      </details>
      <details>
        <summary>表格多出一行或一列，怎么修改？<UiIcon name="down" /></summary>
        <div class="answer">
          <p>在「识别」页的表格「预览」中，右键点击单元格，选择「上侧/下侧增加一行」「左侧/右侧增加一列」或「删除当前行」「删除当前列」。表格至少保留一行一列，历史记录里的表格只能查看。</p>
          <p>要改错字，直接在单元格里输入，按 <kbd>Enter</kbd> 确认或按 <kbd>Esc</kbd> 取消。</p>
        </div>
      </details>
    </section>

    <h2 class="fp-heading">翻译与历史</h2>
    <section class="fp-sheet">
      <details>
        <summary>输入原文后，为什么没有自动翻译？<UiIcon name="down" /></summary>
        <div class="answer">
          <p>打开「自动翻译」后，停止输入 1 秒就会开始翻译。关闭时，点「翻译」或在原文框中按 <kbd>{{ modifier }}</kbd> + <kbd>Enter</kbd>。如果提示连接失败，请检查网络或切换翻译服务。</p>
        </div>
      </details>
      <details>
        <summary>为什么百度和有道翻译无法选择？<UiIcon name="down" /></summary>
        <div class="answer">
          <p>在「服务管理」里点对应服务的「配置」。百度翻译需要 AppID 和 AppKey，有道翻译需要 AppKey 和 AppSecret。保存后回到「翻译」页重新选择。没有密钥时，可以使用微软或谷歌翻译。</p>
          <button class="fp-btn" @click="emit('settings')">打开服务管理</button>
        </div>
      </details>
      <details>
        <summary>已选「永久保留」，为什么早期的历史记录还是会消失？<UiIcon name="down" /></summary>
        <div class="answer">
          <p>「永久保留」只取消时间限制。超过「最多保留条数」后，插件仍会移除最早的记录。可以在「使用偏好」的「历史记录」中调高条数上限，最多保留 5000 条。</p>
          <button class="fp-btn" @click="emit('preferences')">打开使用偏好</button>
        </div>
      </details>
    </section>

    <footer class="faq-foot">
      <span class="fp-meta">第一次使用，或想快速看一遍主要功能？</span>
      <button class="fp-btn" @click="emit('guide')"><UiIcon name="guide" />打开新手指南</button>
    </footer>
  </div>
</template>

<style scoped>
.faq { height: 100%; overflow: auto; }
.faq > * { max-width: 808px; margin-inline: auto; }
h2:first-child { margin-top: 4px; }
section { overflow: hidden; }
details + details { border-top: 1px solid var(--fp-line); }
summary {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  min-height: 44px; padding: 12px 16px; line-height: 20px; list-style: none;
  transition: background-color var(--fp-ease);
}
summary:hover { background: var(--fp-hover); }
summary:active { background: var(--fp-down); }
summary svg { color: var(--fp-muted); transition: transform var(--fp-ease); }
details[open] summary { color: var(--fp-mark); font-weight: 500; background: var(--fp-hover); }
details[open] summary:active { background: var(--fp-down); }
details[open] summary svg { transform: rotate(180deg); color: inherit; }
details[open] .answer { animation: fp-reveal var(--fp-enter); }
.answer { padding: 0 16px 12px; color: var(--fp-sub); line-height: 22px; user-select: text; }
p, ol { margin: 0; }
ol { padding-inline-start: 20px; }
.answer > * + * { margin-top: 8px; }
.answer button { margin-inline-start: -8px; padding-inline: 8px; color: var(--fp-mark); user-select: none; }
.faq-foot { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin-top: 12px; }
.faq-foot .fp-btn { padding-inline: 8px; color: var(--fp-mark); }
</style>
