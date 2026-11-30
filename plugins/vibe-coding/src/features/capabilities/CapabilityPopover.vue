<script setup>
// @ts-check
import { Check, ChevronDown, ChevronUp, Files, Globe2, ListTodo, Terminal, Wrench, X } from '@lucide/vue'
import { useAppStore } from '../../stores/app-store.js'
import { formatToolName } from '../../utils/format.js'

defineProps({
  runtime: { type: Object, required: true },
})

const { state, capabilities, settingsState } = useAppStore()
const GROUP_ICONS = { files: Files, shell: Terminal, tasks: ListTodo, web: Globe2 }

/**
 * 读取复选框事件的勾选状态。
 * @param {Event} event 复选框 change 事件。
 * @returns {boolean} 是否勾选。
 */
function isChecked(event) {
  return /** @type {HTMLInputElement} */ (event.target).checked
}

/**
 * 获取能力分组对应的 Lucide 图标组件。
 * @param {string} groupId 能力分组标识。
 * @returns {unknown} 图标组件。
 */
function capabilityIcon(groupId) {
  return GROUP_ICONS[groupId] || Wrench
}

/**
 * 切换能力分组的折叠状态。
 * @param {string} groupId 能力分组标识。
 * @returns {void} 无返回值。
 */
function toggleCapabilityGroup(groupId) {
  state.ui.collapsedCapabilityGroups[groupId] = !state.ui.collapsedCapabilityGroups[groupId]
}
</script>

<template>
  <div
    class="capability-popover-layer"
    @mousedown.self="state.ui.capabilitiesOpen = false"
  >
    <section class="capability-popover" role="dialog" aria-label="会话能力">
      <div class="capability-popover-header">
        <div><strong>会话能力</strong><small>当前会话独立保存</small></div>
        <button
          class="icon-button"
          type="button"
          v-tooltip.bottom="'关闭能力面板'"
          aria-label="关闭能力面板"
          @click="state.ui.capabilitiesOpen = false"
        >
          <X :size="17" />
        </button>
      </div>
      <div class="capability-popover-body">
        <label class="plugin-development-toggle"
          ><input
            type="checkbox"
            :checked="capabilities.pluginDevelopmentEnabled.value"
            @change="capabilities.togglePluginDevelopment(isChecked($event))"
          /><span class="checkbox-mark"><Check :size="14" /></span
          ><Wrench :size="18" /><span class="plugin-development-copy"
            ><strong>开启插件开发能力</strong
            ><small>自动启用开发 Skill、本地工具和 Web 工具</small></span
          ></label
        >
        <div class="capability-section skill-section">
          <div class="capability-section-title">
            <strong>Skills</strong
            ><small
              >{{ runtime.enabledSkills.length }}/{{
                capabilities.selectableSkills.value.length
              }}</small
            >
          </div>
          <div v-if="!capabilities.selectableSkills.value.length" class="skills-empty">
            用户 Skill 目录为空
          </div>
          <label
            v-for="skill in capabilities.selectableSkills.value"
            :key="skill.id"
            class="capability-row"
            ><input
              type="checkbox"
              :checked="capabilities.skillIsEnabled(skill)"
              @change="capabilities.toggleSkill(skill.id, isChecked($event))"
            /><span class="checkbox-mark"><Check :size="13" /></span
            ><span class="capability-copy"
              ><strong>{{ skill.name }}</strong
              ><small
                v-tooltip="{
                  label: skill.description,
                  side: 'bottom',
                  maxWidth: 360,
                  overflowOnly: true,
                }"
                >{{ skill.description }}</small
              ></span
            ></label
          >
        </div>
        <div class="capability-section tools-section-heading">
          <div class="capability-section-title">
            <strong>Tools</strong
            ><small>{{ capabilities.enabledTools.value.length }}/{{ state.catalog.value.tools.length }}</small>
          </div>
        </div>
        <div
          v-for="group in capabilities.capabilityGroups.value"
          :key="group.id"
          class="capability-section tool-group-section"
        >
          <div class="tool-group-header">
            <button
              class="tool-group-check"
              type="button"
              role="checkbox"
              :aria-checked="
                group.enabled > 0 && group.enabled < group.tools.length
                  ? 'mixed'
                  : group.enabled === group.tools.length
              "
              v-tooltip.bottom="`启用全部 ${group.label}`"
              :aria-label="`启用全部 ${group.label}`"
              @click="
                capabilities.toggleGroup(group, group.enabled !== group.tools.length)
              "
            >
              <span
                class="checkbox-mark"
                :class="{
                  checked: group.enabled === group.tools.length,
                  mixed:
                    group.enabled > 0 && group.enabled < group.tools.length,
                }"
                ><Check :size="13"
              /></span>
            </button>
            <component
              :is="capabilityIcon(group.id)"
              :size="20"
              class="tool-group-icon"
            />
            <button
              class="tool-group-title"
              type="button"
              @click="toggleCapabilityGroup(group.id)"
            >
              <span
                ><strong>{{ group.label }}</strong
                ><small
                  v-tooltip="{
                    label: group.description,
                    side: 'bottom',
                    maxWidth: 360,
                    overflowOnly: true,
                  }"
                  >{{ group.description }}</small
                ></span
              ><em>({{ group.enabled }}/{{ group.tools.length }})</em>
            </button>
            <button
              class="icon-button group-collapse"
              type="button"
              v-tooltip.bottom="
                state.ui.collapsedCapabilityGroups[group.id] ? '展开' : '收起'
              "
              :aria-label="
                state.ui.collapsedCapabilityGroups[group.id] ? '展开' : '收起'
              "
              @click="toggleCapabilityGroup(group.id)"
            >
              <ChevronDown
                v-if="state.ui.collapsedCapabilityGroups[group.id]"
                :size="17"
              /><ChevronUp v-else :size="17" />
            </button>
          </div>
          <div
            v-if="!state.ui.collapsedCapabilityGroups[group.id]"
            class="tool-group-tools"
          >
            <label
              v-for="tool in group.tools"
              :key="tool.name"
              class="tool-capability-row"
              ><input
                type="checkbox"
                :checked="runtime.enabledToolNames.includes(tool.name)"
                @change="
                  capabilities.toggleTool(tool.name, isChecked($event))
                "
              /><span class="tool-switch"><span></span></span
              ><span class="capability-copy"
                ><strong>{{ formatToolName(tool.name) }}</strong
                ><small
                  v-tooltip="{
                    label: tool.description,
                    side: 'bottom',
                    maxWidth: 360,
                    overflowOnly: true,
                  }"
                  >{{ tool.description }}</small
                ></span
              ></label
            >
          </div>
        </div>
        <label class="auto-approve-toggle capability-approval"
          ><input
            type="checkbox"
            :checked="runtime.autoApproveTools"
            @change="settingsState.setAutoApproveTools(isChecked($event))"
          /><span>自动批准工具调用</span></label
        >
      </div>
    </section>
  </div>
</template>
