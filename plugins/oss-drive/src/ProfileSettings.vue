<script setup lang="ts">
import { computed, ref } from 'vue'
import type { DriveBridge, Profile, ProfileInput, ProfileState } from './drive'

const props = defineProps<{ state: ProfileState; bridge: DriveBridge }>()
const emit = defineEmits<{ saved: [state: ProfileState, id?: string]; close: [] }>()

function blank(): ProfileInput {
  return { name: '', endpoint: '', bucket: '', region: 'us-east-1', prefix: '', pathStyle: false,
    publicBase: '', accessKeyId: '', secretAccessKey: '', makeDefault: !props.state.profiles.length }
}

const form = ref(blank())
const message = ref('')
const failed = ref(false)
const testing = ref(false)
const transferring = ref(false)
const busy = computed(() => testing.value || transferring.value)
const removing = ref(false)
const existing = computed(() => props.state.profiles.find(profile => profile.id === form.value.id))

function select(profile?: Profile, defaultId = props.state.defaultId) {
  form.value = profile ? { ...blank(), ...profile, makeDefault: profile.id === defaultId } : blank()
  message.value = ''
  removing.value = false
}

select(props.state.profiles.find(profile => profile.id === props.state.defaultId))

function showError(error: unknown) {
  failed.value = true
  message.value = error instanceof Error ? error.message : '操作失败，请重试'
}

async function copyProfile() {
  if (!existing.value || busy.value) return
  transferring.value = true
  try {
    await props.bridge.copyProfile(existing.value.id)
    failed.value = false
    message.value = '已复制配置和访问密钥'
  } catch (error) {
    showError(error)
  } finally {
    transferring.value = false
  }
}

async function importProfile() {
  if (busy.value) return
  transferring.value = true
  try {
    const { state, id, created } = await props.bridge.importProfileFromClipboard()
    emit('saved', state)
    select(state.profiles.find(profile => profile.id === id), state.defaultId)
    failed.value = false
    message.value = created ? '已导入并保存连接' : '此连接已存在，已选中'
  } catch (error) {
    showError(error)
  } finally {
    transferring.value = false
  }
}

function save() {
  try {
    const previous = form.value.id
    const state = props.bridge.saveProfile({ ...form.value })
    form.value.accessKeyId = ''
    form.value.secretAccessKey = ''
    emit('saved', state, previous ?? state.profiles[state.profiles.length - 1]?.id)
  } catch (error) {
    showError(error)
  }
}

function remove() {
  if (!form.value.id) return
  if (!removing.value) {
    removing.value = true
    return
  }
  try {
    const state = props.bridge.removeProfile(form.value.id)
    select(state.profiles.find(profile => profile.id === state.defaultId))
    emit('saved', state)
  } catch (error) {
    showError(error)
  }
}

async function probe() {
  testing.value = true
  message.value = ''
  try {
    const result = await props.bridge.probe({ ...form.value })
    failed.value = !result.ok
    message.value = result.message
  } catch (error) {
    showError(error)
  } finally {
    testing.value = false
  }
}
</script>

<template>
  <section class="settings" aria-label="存储设置">
    <div class="section-head">
      <div>
        <h2>存储连接</h2>
        <p>配置 S3 兼容存储，设置上传位置和链接域名。</p>
      </div>
      <button class="ghost" :disabled="busy" @click="emit('close')">返回</button>
    </div>
    <div v-if="state.profiles.length" class="profile-list" aria-label="已保存连接">
      <button v-for="profile in state.profiles" :key="profile.id" type="button"
        :aria-pressed="profile.id === form.id" :disabled="busy" @click="select(profile)">
        {{ profile.name }}<span v-if="profile.id === state.defaultId" class="default-label">默认</span>
      </button>
      <button type="button" data-testid="new-profile" :aria-pressed="!form.id" :disabled="busy" @click="select()">＋ 新建连接</button>
    </div>
    <div class="button-row profile-transfer">
      <button type="button" data-testid="copy-profile" :disabled="busy || !existing" @click="copyProfile">复制配置</button>
      <button type="button" data-testid="import-profile" :disabled="busy" @click="importProfile">从剪贴板导入</button>
      <p>复制的配置包含访问密钥。</p>
    </div>
    <p v-if="message" class="notice profile-message" :class="{ error: failed }" data-testid="profile-message" role="status">{{ message }}</p>
    <form @submit.prevent="save">
      <fieldset :disabled="busy">
        <div class="field-grid">
          <label>连接名称<input v-model="form.name" name="name" placeholder="例如 阿里云 OSS" required maxlength="60"></label>
          <label>Bucket<input v-model.trim="form.bucket" name="bucket" placeholder="my-bucket" required maxlength="63" spellcheck="false"></label>
          <label>Endpoint<input v-model.trim="form.endpoint" name="endpoint" placeholder="oss-cn-beijing.aliyuncs.com" spellcheck="false"></label>
          <label>Region<input v-model.trim="form.region" name="region" placeholder="cn-beijing" required spellcheck="false"></label>
          <label>Access Key ID<input v-model="form.accessKeyId" name="accessKeyId" type="password"
            :placeholder="existing ? '已保存，留空沿用' : '输入 Access Key ID'" autocomplete="off" spellcheck="false"></label>
          <label>Secret Access Key<input v-model="form.secretAccessKey" name="secretAccessKey" type="password"
            :placeholder="existing ? '已保存，留空沿用' : '输入 Secret Access Key'" autocomplete="new-password" spellcheck="false"></label>
        </div>
        <details>
          <summary>高级设置</summary>
          <div class="field-grid advanced">
            <label>对象前缀<input v-model="form.prefix" name="prefix" placeholder="例如 uploads"></label>
            <label>公开访问域名<input v-model.trim="form.publicBase" name="publicBase" placeholder="https://files.example.com"></label>
          </div>
          <label class="check"><input v-model="form.pathStyle" name="pathStyle" type="checkbox"> Path-style 寻址</label>
        </details>
        <label class="check"><input v-model="form.makeDefault" name="makeDefault" type="checkbox" :disabled="existing?.id === state.defaultId"> 设为默认连接</label>
        <p class="storage-note">{{ state.credentialStorage === 'system' ? '访问密钥使用系统安全存储加密。' : '当前宿主使用本机密钥加密保存访问凭据。' }}</p>
        <div class="button-row">
          <button type="submit" class="primary" data-testid="save-profile">保存连接</button>
          <button type="button" data-testid="probe" @click="probe">{{ testing ? '正在测试…' : '测试连接' }}</button>
          <button v-if="existing" type="button" class="ghost danger" @click="remove">{{ removing ? '确认移除' : '移除连接' }}</button>
        </div>
      </fieldset>
    </form>
  </section>
</template>
