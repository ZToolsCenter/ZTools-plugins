<template>
  <el-config-provider :locale="zhCn">
  <div class="page">
    <div class="toolbar panel">
      <div class="bar-row">
        <el-input
          v-model="keyword"
          class="kw-input"
          placeholder="搜索模型名称、ID、系列或厂商…"
          clearable
          size="small"
          :prefix-icon="Search"
        />
        <el-radio-group v-model="viewMode" size="small">
          <el-radio-button value="canonical">规范模型</el-radio-button>
          <el-radio-button value="channel">渠道明细</el-radio-button>
        </el-radio-group>
        <div class="bar-spacer" />
        <el-button
          size="small"
          :icon="Refresh"
          circle
          :loading="refreshing"
          title="刷新数据"
          aria-label="刷新数据"
          @click="refresh(true)"
        />
      </div>
      <div class="filters-row">
        <el-select
          v-model="providerFilter"
          style="width: 168px"
          placeholder="全部供应商"
          filterable
          clearable
          size="small"
        >
          <el-option v-for="o in providerOptions" :key="o.value" :label="o.label" :value="o.value">
            <span>{{ o.label }}</span>
            <span class="opt-sub">{{ o.value }}</span>
          </el-option>
        </el-select>
        <el-select v-model="modalityFilter" style="width: 116px" placeholder="输入模态" clearable size="small">
          <el-option v-for="m in MODALITY_OPTIONS" :key="m.value" :label="m.label" :value="m.value" />
        </el-select>
        <el-select
          v-model="capFilter"
          style="width: 152px"
          placeholder="能力标签"
          multiple
          collapse-tags
          collapse-tags-tooltip
          clearable
          size="small"
        >
          <el-option v-for="c in CAPABILITIES" :key="c.key" :label="c.label" :value="c.key" />
        </el-select>
        <el-select v-model="sortBy" style="width: 188px" size="small" aria-label="排序方式">
          <el-option label="最近更新 ↓（默认）" value="lu-desc" />
          <el-option label="发布时间 新→旧" value="rd-desc" />
          <el-option label="发布时间 旧→新" value="rd-asc" />
          <el-option label="输入价格 低→高" value="ci-asc" />
          <el-option label="上下文 大→小" value="ctx-desc" />
          <el-option label="名称 A→Z" value="name-asc" />
        </el-select>
        <el-button v-if="hasFilter" size="small" link type="primary" @click="resetFilters">重置筛选</el-button>
      </div>
    </div>

    <div class="meta-line">
      <div class="meta-left">
        <span>{{ viewMode === 'canonical' ? '规范模型' : '渠道条目' }} {{ baseTotal }} 个 · 筛选出 {{ filteredCount }} 个</span>
        <span>价格取各渠道最低（$/1M tokens），点击数值可复制</span>
      </div>
      <div class="meta-right">
        <el-tooltip v-if="loadError" :content="loadError" placement="top">
          <el-tag size="small" type="warning" effect="light">离线降级 · 展示缓存</el-tag>
        </el-tooltip>
        <span class="dot-live" :class="{ stale: Boolean(loadError) }" />
        <span v-if="fetchedAtTs">数据更新于 {{ formatDateTime(fetchedAtTs) }}</span>
      </div>
    </div>

    <div v-loading="initialLoading" class="table-panel panel">
      <div class="table-inner">
      <el-table
        v-if="viewMode === 'canonical'"
        ref="canonTableRef"
        :data="canonPageRows"
        size="small"
        height="100%"
        :empty-text="emptyText"
        @sort-change="onCanonSortChange"
        @row-click="onCanonRowClick"
      >
        <el-table-column label="模型" min-width="152" fixed="left">
          <template #default="{ row }">
            <div class="model-cell">
              <div class="m-name" :title="row.n">{{ row.n }}</div>
              <div class="m-sub" @click.stop="copyText(row.id)">
                <span class="m-id-text" :title="row.id + '（点击复制）'">{{ row.id }}</span>
                <el-icon class="copy-ico"><CopyDocument /></el-icon>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="Lab / 渠道" width="112">
          <template #default="{ row }">
            <div class="lab-cell">
              <div class="lab-line">
                <span class="lab-logo-box">
                  <img :src="labLogo(row.lab)" loading="lazy" alt="" @error="onLogoErr" />
                </span>
                <span class="lab-name" :title="row.ln">{{ row.ln }}</span>
              </div>
              <div class="sub-text" style="margin-top: 3px">{{ row.offs.length }} 家渠道</div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="上下文 / 输出" width="108">
          <template #header>
            <el-tooltip content="左侧为上下文长度，右侧为最大输出；点击各自复制精确 token 数" placement="top">
              <span class="th-label">上下文 / 输出</span>
            </el-tooltip>
          </template>
          <template #default="{ row }">
            <div class="pair-cell">
              <el-tooltip :content="row.ctx > 0 ? '上下文 ' + formatExact(row.ctx) + ' tokens · 点击复制' : '暂无数据'" placement="top">
                <span v-if="row.ctx > 0" class="num-copy" @click.stop="copyText(String(row.ctx))">{{ formatTokens(row.ctx) }}</span>
                <span v-else class="sub-text">—</span>
              </el-tooltip>
              <span class="pair-sep">/</span>
              <el-tooltip :content="row.out > 0 ? '最大输出 ' + formatExact(row.out) + ' tokens · 点击复制' : '暂无数据'" placement="top">
                <span v-if="row.out > 0" class="num-copy" @click.stop="copyText(String(row.out))">{{ formatTokens(row.out) }}</span>
                <span v-else class="sub-text">—</span>
              </el-tooltip>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="价格 入/出" width="116">
          <template #header>
            <el-tooltip content="各渠道最低输入价 / 输出价（$ / 1M tokens）；点击各自数值复制" placement="top">
              <span class="th-label">价格 入/出</span>
            </el-tooltip>
          </template>
          <template #default="{ row }">
            <div class="pair-cell">
              <el-tooltip :content="'输入价 $/1M tokens · 点击复制 ' + (row.ci ?? '')" :disabled="row.ci == null" placement="top">
                <span class="num-copy" @click.stop="row.ci != null && copyText(String(row.ci))">{{ formatPrice(row.ci) }}</span>
              </el-tooltip>
              <span class="pair-sep">/</span>
              <el-tooltip :content="'输出价 $/1M tokens · 点击复制 ' + (row.co ?? '')" :disabled="row.co == null" placement="top">
                <span class="num-copy" @click.stop="row.co != null && copyText(String(row.co))">{{ formatPrice(row.co) }}</span>
              </el-tooltip>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="模态 入→出" width="104">
          <template #default="{ row }">
            <el-tooltip :content="modalitySummary(row.mi, row.mo)" placement="top">
              <div class="mod-line">
                <span v-for="m in row.mi.slice(0, 2)" :key="'i' + m" class="mod-pill" :class="modalityMeta(m).cls">{{ modalityMeta(m).short }}</span>
                <span v-if="row.mi.length > 2" class="mod-more">+{{ row.mi.length - 2 }}</span>
                <span class="mod-arrow">→</span>
                <span v-for="m in row.mo.slice(0, 1)" :key="'o' + m" class="mod-pill" :class="modalityMeta(m).cls">{{ modalityMeta(m).short }}</span>
                <span v-if="row.mo.length > 1" class="mod-more">+{{ row.mo.length - 1 }}</span>
              </div>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column label="能力" width="88">
          <template #default="{ row }">
            <el-tooltip :content="activeCapText(row) || '无特殊能力标记'" placement="top">
              <div class="cap-wrap">
                <span v-for="c in activeCaps(row).slice(0, 2)" :key="c.key" class="cap-pill">{{ c.short }}</span>
                <span v-if="activeCaps(row).length > 2" class="cap-more">+{{ activeCaps(row).length - 2 }}</span>
              </div>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column prop="rd" label="发布日期" width="92" sortable="custom">
          <template #default="{ row }">
            <span class="date-text">{{ row.rd || '—' }}</span>
          </template>
        </el-table-column>
      </el-table>

      <el-table
        v-else
        :data="channelPageRows"
        size="small"
        height="100%"
        :empty-text="emptyText"
        @row-click="onChannelRowClick"
      >
        <el-table-column label="模型（渠道条目）" min-width="162" fixed="left">
          <template #default="{ row }">
            <div class="model-cell">
              <div class="m-name" :title="row.n">{{ row.n }}</div>
              <div class="m-sub" @click.stop="copyText(row.p + '/' + row.id)">
                <span class="m-id-text" :title="row.p + '/' + row.id + '（点击复制）'">{{ row.p }}/{{ row.id }}</span>
                <el-icon class="copy-ico"><CopyDocument /></el-icon>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="供应商" width="108" show-overflow-tooltip>
          <template #default="{ row }">
            <div class="lab-cell">
              <div class="m-name" style="font-weight: 500; font-size: 12px">{{ row.pn }}</div>
              <div class="sub-text mono" style="margin-top: 3px">{{ row.p }}</div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="上下文 / 输出" width="108">
          <template #default="{ row }">
            <div class="pair-cell">
              <span v-if="row.ctx > 0" class="num-copy" @click.stop="copyText(String(row.ctx))">{{ formatTokens(row.ctx) }}</span>
              <span v-else class="sub-text">—</span>
              <span class="pair-sep">/</span>
              <span v-if="row.out > 0" class="num-copy" @click.stop="copyText(String(row.out))">{{ formatTokens(row.out) }}</span>
              <span v-else class="sub-text">—</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="价格 入/出" width="116">
          <template #default="{ row }">
            <div class="pair-cell">
              <span class="num-copy" @click.stop="row.ci != null && copyText(String(row.ci))">{{ formatPrice(row.ci) }}</span>
              <span class="pair-sep">/</span>
              <span class="num-copy" @click.stop="row.co != null && copyText(String(row.co))">{{ formatPrice(row.co) }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="模态 入→出" width="104">
          <template #default="{ row }">
            <el-tooltip :content="modalitySummary(row.mi, row.mo)" placement="top">
              <div class="mod-line">
                <span v-for="m in row.mi.slice(0, 2)" :key="'i' + m" class="mod-pill" :class="modalityMeta(m).cls">{{ modalityMeta(m).short }}</span>
                <span v-if="row.mi.length > 2" class="mod-more">+{{ row.mi.length - 2 }}</span>
                <span class="mod-arrow">→</span>
                <span v-for="m in row.mo.slice(0, 1)" :key="'o' + m" class="mod-pill" :class="modalityMeta(m).cls">{{ modalityMeta(m).short }}</span>
              </div>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column label="发布日期" width="112">
          <template #default="{ row }">
            <el-tag v-if="row.st" size="small" type="warning" effect="plain" style="margin-right: 4px">{{ statusLabel(row.st) }}</el-tag>
            <span class="date-text">{{ row.rd || '—' }}</span>
          </template>
        </el-table-column>
      </el-table>
      </div>
    </div>

    <div class="pager-bar">
      <span class="pager-summary">第 {{ filteredCount ? page : 0 }} / {{ totalPages }} 页</span>
      <el-pagination
        v-model:current-page="page"
        v-model:page-size="pageSize"
        :page-sizes="[20, 50, 100]"
        :pager-count="5"
        :total="filteredCount"
        layout="sizes, prev, pager, next"
        size="small"
        background
      />
    </div>

    <el-drawer v-model="drawerVisible" class="model-drawer" size="680px" destroy-on-close>
      <template #header>
        <div class="drawer-title">
          <span class="drawer-title-name">{{ drawerTitle }}</span>
          <span v-if="drawerSubId" class="m-sub">
            <span class="m-id-text">{{ drawerSubId }}</span>
            <el-icon class="copy-ico" @click="copyText(drawerSubId)"><CopyDocument /></el-icon>
          </span>
        </div>
      </template>
      <div v-if="detailModel || detailChannel" class="drawer-body">
        <div v-if="detailChannel" class="focus-card">
          <div class="focus-line">
            <b>当前渠道：</b>{{ detailChannel.pn }}（{{ detailChannel.p }}）
            <el-tag v-if="detailChannel.st" size="small" type="warning" effect="light">{{ statusLabel(detailChannel.st) }}</el-tag>
          </div>
          <div class="focus-line">
            <span>调用 ID：</span>
            <span class="kv-copy" @click="copyText(detailChannel.p + '/' + detailChannel.id)">
              {{ detailChannel.p }}/{{ detailChannel.id }}
              <el-icon><CopyDocument /></el-icon>
            </span>
          </div>
          <div class="focus-line">
            <span>该渠道：输入 {{ formatPrice(detailChannel.ci) }} / 输出 {{ formatPrice(detailChannel.co) }} · 上下文 {{ formatExact(detailChannel.ctx) }} · 输出 {{ formatExact(detailChannel.out) }}</span>
          </div>
        </div>

        <template v-if="detailModel">
          <div>
            <div class="drawer-section-head">
              <span class="drawer-section-title">{{ detailChannel ? '规范模型参数' : '模型参数' }}（与 models.dev 一致）</span>
              <el-button size="small" link type="primary" @click="openExternal('https://models.dev/models/' + detailModel.id)">在 models.dev 查看 ↗</el-button>
            </div>
            <el-descriptions :column="2" border size="small">
              <el-descriptions-item label="上下文窗口">
                <span class="kv-copy" @click="copyText(String(detailModel.ctx))">{{ formatExact(detailModel.ctx) }}<el-icon><CopyDocument /></el-icon></span>
              </el-descriptions-item>
              <el-descriptions-item label="最大输出">
                <span class="kv-copy" @click="copyText(String(detailModel.out))">{{ formatExact(detailModel.out) }}<el-icon><CopyDocument /></el-icon></span>
              </el-descriptions-item>
              <el-descriptions-item label="最低输入价格">
                <span class="kv-copy" @click="copyNullable(detailModel.ci)">{{ formatPrice(detailModel.ci) }}<el-icon v-if="detailModel.ci != null"><CopyDocument /></el-icon></span>
              </el-descriptions-item>
              <el-descriptions-item label="最低输出价格">
                <span class="kv-copy" @click="copyNullable(detailModel.co)">{{ formatPrice(detailModel.co) }}<el-icon v-if="detailModel.co != null"><CopyDocument /></el-icon></span>
              </el-descriptions-item>
              <el-descriptions-item label="Lab">{{ detailModel.ln }}</el-descriptions-item>
              <el-descriptions-item label="发布 / 更新">{{ detailModel.rd || '—' }} / {{ detailModel.lu || '—' }}</el-descriptions-item>
              <el-descriptions-item v-if="detailModel.kn" label="知识截止">{{ detailModel.kn }}</el-descriptions-item>
              <el-descriptions-item v-if="detailModel.lic" label="许可证">{{ detailModel.lic }}</el-descriptions-item>
              <el-descriptions-item label="输入模态" :span="2">
                <div class="tag-row">
                  <el-tag v-for="m in detailModel.mi" :key="m" size="small" effect="plain">{{ modalityMeta(m).label }}</el-tag>
                </div>
              </el-descriptions-item>
              <el-descriptions-item label="输出模态" :span="2">
                <div class="tag-row">
                  <el-tag v-for="m in detailModel.mo" :key="m" size="small" effect="plain">{{ modalityMeta(m).label }}</el-tag>
                </div>
              </el-descriptions-item>
              <el-descriptions-item label="能力支持" :span="2">
                <div class="cap-check-list">
                  <span v-for="c in CAPABILITIES" :key="c.key" class="cap-check" :class="detailModel[c.key] ? 'on' : 'off'">
                    <el-icon><CircleCheckFilled v-if="detailModel[c.key]" /><CircleClose v-else /></el-icon>{{ c.label }}
                  </span>
                </div>
              </el-descriptions-item>
            </el-descriptions>
          </div>

          <div v-if="detailModel.desc">
            <div class="drawer-section-title" style="margin-bottom: 6px">模型描述</div>
            <p class="drawer-desc">{{ detailModel.desc }}</p>
          </div>

          <div>
            <div class="drawer-section-head">
              <span class="drawer-section-title">各渠道报价对比（{{ detailModel.offs.length }} 家）</span>
              <span class="sub-text">按输入价升序 · 点击行复制完整调用 ID</span>
            </div>
            <el-table :data="detailModel.offs" size="small" max-height="320" @row-click="onOfferingClick">
              <el-table-column label="供应商" min-width="126" show-overflow-tooltip>
                <template #default="{ row }">
                  <div>
                    <div style="font-size: 12px; font-weight: 500">{{ row.pn }}</div>
                    <div class="sub-text mono">{{ row.p }}</div>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="上下文" width="72">
                <template #default="{ row }">
                  <span class="num-copy" @click.stop="row.ctx > 0 && copyText(String(row.ctx))">{{ formatTokens(row.ctx) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="最大输出" width="76">
                <template #default="{ row }">
                  <span class="num-copy" @click.stop="row.out > 0 && copyText(String(row.out))">{{ formatTokens(row.out) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="输入价" width="74">
                <template #default="{ row }">
                  <span class="num-copy" @click.stop="row.ci != null && copyText(String(row.ci))">{{ formatPrice(row.ci) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="输出价" width="76">
                <template #default="{ row }">
                  <span class="num-copy" @click.stop="row.co != null && copyText(String(row.co))">{{ formatPrice(row.co) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="渠道模型 ID" min-width="120" show-overflow-tooltip>
                <template #default="{ row }">
                  <span class="m-id-text" style="font-size: 11px">{{ row.id }}</span>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </template>

        <el-descriptions v-else-if="detailChannel" :column="2" border size="small">
          <el-descriptions-item label="输入模态" :span="2">
            <div class="tag-row">
              <el-tag v-for="m in detailChannel.mi" :key="m" size="small" effect="plain">{{ modalityMeta(m).label }}</el-tag>
            </div>
          </el-descriptions-item>
          <el-descriptions-item label="输出模态" :span="2">
            <div class="tag-row">
              <el-tag v-for="m in detailChannel.mo" :key="m" size="small" effect="plain">{{ modalityMeta(m).label }}</el-tag>
            </div>
          </el-descriptions-item>
          <el-descriptions-item label="发布日期">{{ detailChannel.rd || '—' }}</el-descriptions-item>
          <el-descriptions-item label="最近更新">{{ detailChannel.lu || '—' }}</el-descriptions-item>
          <el-descriptions-item v-if="detailChannel.kn" label="知识截止" :span="2">{{ detailChannel.kn }}</el-descriptions-item>
        </el-descriptions>
      </div>
    </el-drawer>
  </div>
  </el-config-provider>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { TableInstance } from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import { ElConfigProvider } from 'element-plus/es/components/config-provider/index'
import 'element-plus/es/components/config-provider/style/css'
import { CopyDocument, CircleCheckFilled, CircleClose, Refresh, Search } from '@element-plus/icons-vue'
import {
  CAPABILITIES,
  MODALITY_OPTIONS,
  formatDateTime,
  formatExact,
  formatPrice,
  formatTokens,
  modalityMeta,
  statusLabel
} from './format'
import { fetchCatalog } from './normalize'
import { loadCache, saveCache } from './storage'
import type { CapKey, ChannelRow, ModelRow, Offering, SortKey, ViewMode } from './types'

const viewMode = ref<ViewMode>('canonical')
const keyword = ref('')
const providerFilter = ref('')
const modalityFilter = ref('')
const capFilter = ref<CapKey[]>([])
const sortBy = ref<SortKey>('lu-desc')
const page = ref(1)
const pageSize = ref(20)

const allModels = ref<ModelRow[]>([])
const allChannels = ref<ChannelRow[]>([])
const fetchedAtTs = ref(0)
const refreshing = ref(false)
const loadError = ref('')

const drawerVisible = ref(false)
const detailModel = ref<ModelRow | null>(null)
const detailChannel = ref<ChannelRow | null>(null)

const canonTableRef = ref<TableInstance>()
let suppressSortEvent = false

const modelMap = computed(() => {
  const m = new Map<string, ModelRow>()
  for (const row of allModels.value) m.set(row.id, row)
  return m
})

const baseTotal = computed(() => (viewMode.value === 'canonical' ? allModels.value.length : allChannels.value.length))
const initialLoading = computed(() => refreshing.value && allModels.value.length === 0)
const emptyText = computed(() => (initialLoading.value ? '正在加载模型数据…' : '无匹配模型，试试放宽筛选条件'))

const providerOptions = computed(() => {
  const map = new Map<string, string>()
  for (const c of allChannels.value) if (!map.has(c.p)) map.set(c.p, c.pn)
  return [...map.entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label))
})

const hasFilter = computed(() =>
  Boolean(keyword.value.trim() || providerFilter.value || modalityFilter.value || capFilter.value.length || sortBy.value !== 'lu-desc')
)

function matchTerms(fields: (string | undefined)[], kw: string): boolean {
  const terms = kw.toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return true
  const hay = fields.filter(Boolean).join(' ').toLowerCase()
  return terms.every((t) => hay.includes(t))
}

function commonPass(r: { mi: string[]; r: boolean; t: boolean; w: boolean; a: boolean }): boolean {
  if (modalityFilter.value && !r.mi.includes(modalityFilter.value)) return false
  for (const c of capFilter.value) if (!r[c]) return false
  return true
}

type SortableItem = { n: string; id: string; lu: string; rd: string; ci: number | null; ctx: number }

function compareBySort(a: SortableItem, b: SortableItem): number {
  const key = sortBy.value
  if (key === 'lu-desc') {
    return (b.lu || '').localeCompare(a.lu || '') || a.n.localeCompare(b.n)
  }
  if (key === 'rd-desc' || key === 'rd-asc') {
    const ad = a.rd || ''
    const bd = b.rd || ''
    if (!ad && !bd) return a.n.localeCompare(b.n)
    if (!ad) return 1
    if (!bd) return -1
    const cmp = key === 'rd-desc' ? bd.localeCompare(ad) : ad.localeCompare(bd)
    return cmp || a.n.localeCompare(b.n)
  }
  if (key === 'ci-asc') {
    const av = a.ci == null ? Number.POSITIVE_INFINITY : a.ci
    const bv = b.ci == null ? Number.POSITIVE_INFINITY : b.ci
    return av - bv || a.n.localeCompare(b.n)
  }
  if (key === 'ctx-desc') {
    return b.ctx - a.ctx || a.n.localeCompare(b.n)
  }
  return a.n.localeCompare(b.n)
}

const filteredModels = computed<ModelRow[]>(() => {
  const kw = keyword.value.trim()
  const list = allModels.value.filter((r) => {
    if (providerFilter.value && !r.offs.some((o) => o.p === providerFilter.value)) return false
    if (!commonPass(r)) return false
    return matchTerms([r.n, r.id, r.fam, r.ln, r.lab], kw)
  })
  return list.sort(compareBySort)
})

const filteredChannels = computed<ChannelRow[]>(() => {
  const kw = keyword.value.trim()
  const list = allChannels.value.filter((r) => {
    if (providerFilter.value && r.p !== providerFilter.value) return false
    if (!commonPass(r)) return false
    return matchTerms([r.n, r.id, r.p + '/' + r.id, r.p, r.pn], kw)
  })
  return list.sort(compareBySort)
})

const filteredCount = computed(() =>
  viewMode.value === 'canonical' ? filteredModels.value.length : filteredChannels.value.length
)
const totalPages = computed(() => Math.max(1, Math.ceil(filteredCount.value / pageSize.value)))

const canonPageRows = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filteredModels.value.slice(start, start + pageSize.value)
})
const channelPageRows = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filteredChannels.value.slice(start, start + pageSize.value)
})

watch([keyword, providerFilter, modalityFilter, viewMode, sortBy, pageSize, () => capFilter.value.join(',')], () => {
  page.value = 1
})

watch(totalPages, (tp) => {
  if (page.value > tp) page.value = tp
})

watch(sortBy, (v) => {
  if (!suppressSortEvent && !v.startsWith('rd-')) {
    canonTableRef.value?.clearSort()
  }
})

function onCanonSortChange({ prop, order }: { prop: string | null; order: string | null }) {
  if (suppressSortEvent || prop !== 'rd') return
  suppressSortEvent = true
  if (order === 'ascending') sortBy.value = 'rd-asc'
  else if (order === 'descending') sortBy.value = 'rd-desc'
  else sortBy.value = 'lu-desc'
  suppressSortEvent = false
}

function resetFilters() {
  keyword.value = ''
  providerFilter.value = ''
  modalityFilter.value = ''
  capFilter.value = []
  sortBy.value = 'lu-desc'
  page.value = 1
}

function activeCaps(row: Record<string, unknown>) {
  return CAPABILITIES.filter((c) => Boolean(row[c.key]))
}

function activeCapText(row: Record<string, unknown>): string {
  return activeCaps(row).map((c) => c.label).join('、')
}

function modalitySummary(mi: string[], mo: string[]): string {
  const inText = mi.map((m) => modalityMeta(m).label).join('、') || '—'
  const outText = mo.map((m) => modalityMeta(m).label).join('、') || '—'
  return `输入模态：${inText} → 输出模态：${outText}`
}

function labLogo(lab: string): string {
  return `https://models.dev/logos/labs/${encodeURIComponent(lab)}.svg`
}

function onLogoErr(e: Event) {
  const img = e.target as HTMLImageElement | null
  if (img) img.style.display = 'none'
}

function onCanonRowClick(row: ModelRow) {
  detailModel.value = row
  detailChannel.value = null
  drawerVisible.value = true
}

function onChannelRowClick(row: ChannelRow) {
  detailChannel.value = row
  detailModel.value = modelMap.value.get(row.cid) || modelMap.value.get(row.id) || modelMap.value.get(`${row.p}/${row.id}`) || null
  drawerVisible.value = true
}

function onOfferingClick(row: Offering) {
  copyText(`${row.p}/${row.id}`)
}

function copyNullable(v: number | null) {
  if (v != null) copyText(String(v))
}

const drawerTitle = computed(() => detailModel.value?.n || detailChannel.value?.n || '模型详情')
const drawerSubId = computed(() =>
  detailChannel.value ? detailChannel.value.p + '/' + detailChannel.value.id : detailModel.value?.id || ''
)

async function copyText(text: string) {
  if (!text) return
  let ok = false
  try {
    if (window.ztools?.copyText) {
      window.ztools.copyText(text)
      ok = true
    }
  } catch {
    ok = false
  }
  if (!ok && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      ok = true
    } catch {
      ok = false
    }
  }
  if (ok) ElMessage.success({ message: `已复制 ${text}`, duration: 1200, grouping: true })
  else ElMessage.warning({ message: '复制失败：剪贴板不可用或未授权', duration: 2000 })
}

function openExternal(url: string) {
  try {
    if (window.ztools?.shellOpenExternal) {
      window.ztools.shellOpenExternal(url)
      return
    }
  } catch {
    /* fallback below */
  }
  try {
    window.open(url, '_blank', 'noopener')
  } catch {
    /* ignore */
  }
}

async function refresh(manual: boolean) {
  if (refreshing.value) return
  refreshing.value = true
  try {
    const res = await fetchCatalog()
    allModels.value = res.models
    allChannels.value = res.channels
    fetchedAtTs.value = res.fetchedAt
    loadError.value = ''
    saveCache({ v: 2, fetchedAt: res.fetchedAt, models: res.models, channels: res.channels })
    if (manual) ElMessage.success({ message: '模型数据已更新', duration: 1500 })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (allModels.value.length) loadError.value = '刷新失败（' + msg + '），当前展示本地缓存数据'
    else loadError.value = '数据加载失败（' + msg + '），请检查网络后重试'
  } finally {
    refreshing.value = false
  }
}

onMounted(() => {
  try {
    const cached = loadCache()
    if (cached) {
      allModels.value = cached.models
      allChannels.value = cached.channels
      fetchedAtTs.value = cached.fetchedAt
    }
  } catch {
    /* cache optional */
  }
  void refresh(false)
  try {
    window.ztools?.onPluginEnter?.((param) => {
      const kw = typeof param?.payload === 'string' ? param.payload.trim() : ''
      if (kw) keyword.value = kw
    })
  } catch {
    /* host optional */
  }
  try {
    window.ztools?.setExpendHeight?.(600)
  } catch {
    /* host optional */
  }
})
</script>
