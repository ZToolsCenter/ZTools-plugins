<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import ProfileSettings from './ProfileSettings.vue'
import { formatBytes } from './drive'
import type { AddResult, HistoryItem, LinkKind, ProfileState, Task, TaskStatus } from './drive'

const bridge = window.ossDrive
const profileState = ref<ProfileState>(bridge?.listProfiles() ?? { profiles: [], defaultId: '', credentialStorage: 'local' })
const selected = ref(profileState.value.defaultId)
const view = ref<'queue' | 'history' | 'settings'>(profileState.value.profiles.length ? 'queue' : 'settings')
const tasks = ref<Task[]>([])
const history = ref<HistoryItem[]>([])
const message = ref('')
const failed = ref(false)
const dragging = ref(false)
const picking = ref(false)
const confirmDeleteId = ref('')
const deletingId = ref('')
const deleteError = ref('')
let interval: number | undefined
let historyRevision = -1

const selectedProfile = computed(() => profileState.value.profiles.find(profile => profile.id === selected.value))
const staged = computed(() => tasks.value.filter(task => task.status === 'staged').length)
const finished = computed(() => tasks.value.some(task => ['done', 'failed', 'cancelled'].includes(task.status)))
const statuses: Record<TaskStatus, string> = {
  staged: '待上传', waiting: '排队中', uploading: '上传中', cancelling: '取消中',
  done: '已上传', failed: '失败', cancelled: '已取消',
}

function refresh() {
  const snapshot = bridge?.snapshot()
  if (!snapshot) return
  tasks.value = snapshot.tasks
  if (snapshot.revision !== historyRevision) {
    history.value = bridge?.history() ?? []
    historyRevision = snapshot.revision
  }
}

function notice(text: string, error = false) {
  message.value = text
  failed.value = error
}

function showError(error: unknown) {
  notice(error instanceof Error ? error.message : '操作失败，请重试', true)
}

function show(next: typeof view.value) {
  if (next !== view.value) cancelDelete()
  view.value = next
  notice('')
  refresh()
}

function saveProfiles(state: ProfileState, id?: string) {
  profileState.value = state
  if (id || !state.profiles.some(profile => profile.id === selected.value)) selected.value = id || state.defaultId
  if (id) {
    show('queue')
    notice('连接已保存')
  }
}

async function add(result: Promise<AddResult> | undefined) {
  if (!result) return
  try {
    const { added, errors } = await result
    if (added) show('queue')
    if (errors.length) notice(errors.join('。'), true)
  } catch (error) {
    showError(error)
  }
}

async function choose() {
  if (!bridge || picking.value) return
  picking.value = true
  try {
    await add(bridge.chooseFiles())
  } finally {
    picking.value = false
  }
}

function drop(event: DragEvent) {
  dragging.value = false
  const files = Array.from(event.dataTransfer?.files ?? [])
  const host = window.ztools as { getPathForFile?(file: File): string } | undefined
  const paths = files.map(file => host?.getPathForFile?.(file)).filter((item): item is string => Boolean(item))
  if (paths.length) void add(bridge?.addFiles(paths))
  else notice('请拖入本地文件', true)
}

function mutate(action: () => void) {
  try {
    action()
    refresh()
  } catch (error) {
    showError(error)
  }
}

async function copy(id: string, kind: LinkKind) {
  try {
    await bridge?.copyLink(id, kind)
    notice(kind === 'signed' ? '已复制临时链接，有效期 1 小时' : kind === 'public' ? '已复制公开直链' : '已复制对象路径')
  } catch (error) {
    showError(error)
  }
}

function askDelete(id: string) {
  if (deletingId.value) return
  confirmDeleteId.value = id
  deleteError.value = ''
  notice('')
}

function cancelDelete() {
  confirmDeleteId.value = ''
  deleteError.value = ''
}

async function deleteRemote(id: string) {
  if (!bridge || confirmDeleteId.value !== id || deletingId.value) return
  deletingId.value = id
  deleteError.value = ''
  try {
    await bridge.deleteRemote(id)
    refresh()
    if (confirmDeleteId.value === id) cancelDelete()
    if (view.value === 'history') notice('已删除远端文件')
  } catch (error) {
    if (confirmDeleteId.value === id) {
      deleteError.value = error instanceof Error ? error.message : '删除失败，请重试'
    } else {
      showError(error)
    }
  } finally {
    deletingId.value = ''
  }
}

function hasPublic(id?: string) {
  return Boolean(profileState.value.profiles.find(profile => profile.id === id)?.publicBase)
}

function hasProfile(id?: string) {
  return profileState.value.profiles.some(profile => profile.id === id)
}

onMounted(() => {
  refresh()
  window.ztools?.onPluginEnter(({ code, payload }) => {
    if (interval === undefined) interval = window.setInterval(refresh, 200)
    refresh()
    if (code !== 'upload-files' || !Array.isArray(payload)) return
    const paths = payload.filter(file => file && file.isDirectory !== true && typeof file.path === 'string')
      .map(file => file.path as string)
    if (paths.length) void add(bridge?.addFiles(paths))
  })
  window.ztools?.onPluginOut(() => {
    bridge?.suspend()
    window.clearInterval(interval)
    interval = undefined
    dragging.value = false
    cancelDelete()
  })
  interval ??= window.setInterval(refresh, 200)
})

onUnmounted(() => window.clearInterval(interval))
</script>

<template>
  <main class="drive" @dragover.prevent @drop.prevent="drop">
    <header class="top">
      <h1>OSS 网盘</h1>
      <nav aria-label="页面">
        <button data-testid="queue-tab" :aria-current="view === 'queue' ? 'page' : undefined" @click="show('queue')">上传</button>
        <button data-testid="history-tab" :aria-current="view === 'history' ? 'page' : undefined" @click="show('history')">历史</button>
        <button data-testid="settings-tab" :aria-current="view === 'settings' ? 'page' : undefined" @click="show('settings')">设置</button>
      </nav>
    </header>
    <p v-if="!bridge" class="notice">请在 ZTools 中打开插件以使用存储与上传功能。</p>
    <ProfileSettings v-else-if="view === 'settings'" :state="profileState" :bridge="bridge" @saved="saveProfiles" @close="show('queue')" />
    <template v-else>
      <section v-if="view === 'queue'" aria-label="上传队列">
        <div class="section-head destination">
          <div>
            <h2>上传目标</h2>
            <p v-if="selectedProfile" class="break-text">{{ selectedProfile.bucket }}/{{ selectedProfile.prefix ? selectedProfile.prefix + '/' : '' }}</p>
          </div>
          <select v-if="profileState.profiles.length" v-model="selected" aria-label="上传目标" data-testid="target">
            <option v-for="profile in profileState.profiles" :key="profile.id" :value="profile.id">{{ profile.name }}</option>
          </select>
          <button v-else class="primary" @click="show('settings')">配置存储</button>
        </div>
        <div class="dropzone" :class="{ dragging }" @dragenter.prevent="dragging = true" @dragleave.self="dragging = false">
          <div class="drop-icon" aria-hidden="true">↑</div>
          <div><strong>拖入文件上传</strong><p>支持一次选择多个文件</p></div>
          <button data-testid="choose" :disabled="picking" @click="choose">选择文件</button>
        </div>
        <div v-if="tasks.length" class="section-head queue-controls">
          <h2>上传队列 <span class="count">{{ tasks.length }}</span></h2>
          <button v-if="finished" class="ghost" @click="mutate(bridge.clearFinished)">清理已结束</button>
          <button v-if="staged" class="primary" data-testid="start" :disabled="!selected" @click="mutate(() => bridge!.start(selected))">上传 {{ staged }} 个文件</button>
        </div>
        <ul v-if="tasks.length" class="rows" data-testid="tasks">
          <li v-for="task in tasks" :key="task.id" class="row" :data-status="task.status">
            <div class="row-info">
              <strong class="truncate" :title="task.name">{{ task.name }}</strong>
              <div class="row-meta">
                <span>{{ formatBytes(task.size) }}</span><span v-if="task.profileName">{{ task.profileName }}</span>
                <span class="status" :class="task.status">{{ statuses[task.status] }}</span>
              </div>
              <progress v-if="task.status === 'uploading' || task.status === 'cancelling'" :value="task.loaded" :max="task.size || 1" :aria-label="task.name + ' 上传进度'" />
              <p v-if="task.error" class="row-error">{{ task.error }}</p>
            </div>
            <div class="row-actions">
              <template v-if="task.status === 'done'">
                <button v-if="hasPublic(task.profileId)" class="compact" data-testid="public-link" @click="copy(task.id, 'public')">公开直链</button>
                <button v-if="hasProfile(task.profileId)" class="compact" data-testid="signed-link" @click="copy(task.id, 'signed')">临时链接</button>
                <button class="compact ghost" @click="copy(task.id, 'key')">对象路径</button>
              </template>
              <button v-if="task.status === 'waiting' || task.status === 'uploading'" class="compact ghost" @click="mutate(() => bridge!.cancel(task.id))">取消</button>
              <button v-if="task.status === 'failed' || task.status === 'cancelled'" class="compact" @click="mutate(() => bridge!.retry(task.id))">重试</button>
              <button v-if="['staged', 'failed', 'cancelled'].includes(task.status)" class="compact ghost" @click="mutate(() => bridge!.remove(task.id))">移除</button>
            </div>
          </li>
        </ul>
      </section>
      <section v-else aria-label="上传历史">
        <div class="section-head"><h2>上传历史 <span v-if="history.length" class="count">{{ history.length }}</span></h2></div>
        <p v-if="!history.length" class="empty">上传成功的文件会显示在这里。</p>
        <ul v-else class="rows" data-testid="history">
          <li v-for="item in history" :key="item.id" class="row history-row" :data-history-id="item.id">
            <div class="row-info">
              <strong class="truncate" :title="item.key">{{ item.name }}</strong>
              <div class="row-meta"><span>{{ item.profileName }}</span><span>{{ formatBytes(item.size) }}</span><span>{{ new Date(item.completedAt).toLocaleString() }}</span></div>
            </div>
            <div class="row-actions">
              <button v-if="hasPublic(item.profileId)" class="compact" data-testid="public-link" :disabled="deletingId === item.id" @click="copy(item.id, 'public')">公开直链</button>
              <button v-if="hasProfile(item.profileId)" class="compact" data-testid="signed-link" :disabled="deletingId === item.id" @click="copy(item.id, 'signed')">临时链接</button>
              <button class="compact ghost" :disabled="deletingId === item.id" @click="copy(item.id, 'key')">对象路径</button>
              <button v-if="hasProfile(item.profileId)" class="compact ghost danger" data-testid="delete-remote"
                :disabled="!!deletingId" :aria-expanded="confirmDeleteId === item.id" @click="askDelete(item.id)">删除远端</button>
            </div>
            <div v-if="confirmDeleteId === item.id" class="delete-confirm" data-testid="delete-confirm">
              <p>从「{{ item.profileName }}」删除文件「{{ item.name }}」？</p>
              <div class="button-row">
                <button class="compact ghost" data-testid="cancel-delete" :disabled="!!deletingId" @click="cancelDelete">取消</button>
                <button class="compact danger" data-testid="confirm-delete" :disabled="!!deletingId" @click="deleteRemote(item.id)">
                  {{ deletingId === item.id ? '正在删除…' : '确认删除' }}
                </button>
              </div>
              <p v-if="deleteError" class="row-error" role="status" data-testid="delete-error">{{ deleteError }}</p>
            </div>
          </li>
        </ul>
      </section>
      <p v-if="message" class="notice" :class="{ error: failed }" role="status" data-testid="notice">{{ message }}</p>
    </template>
  </main>
</template>
