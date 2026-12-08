/**
 * queryClient — 全应用共享的 TanStack Query 客户端（框架无关核心）。
 *
 * 为什么用 @tanstack/query-core 而不是完整 react/vue 适配：
 * 本项目是原生 JS、无前端框架，query-core 只提供缓存、去重、失效、
 * 订阅这些与框架无关的能力，正好满足「服务端数据本地缓存」的需求，
 * 不引入任何框架绑定。
 *
 * 设计约定
 * --------
 * - 单例：全应用只持有一个 QueryClient，避免多份互不相通的缓存；
 * - 不持久化：默认内存缓存。协议/积分这类服务端权威数据持久化会有
 *   「展示过期数据」的风险；协议文本另有自己的本地文件作离线兜底，
 *   不依赖 Query 缓存做持久化；
 * - 不新增网络出口：queryFn 一律复用已有的客户端（IdentityClient 等），
 *   保持既有的鉴权、刷新、限速链路不变；
 * - queryKey 集中在此登记，避免各处手写字符串导致失效不命中。
 */

import { QueryClient } from '@tanstack/query-core';

/** 集中登记的 queryKey，防止各调用方手写字符串拼错导致失效不命中。 */
export const QUERY_KEYS = {
  /** 图片工具箱协议最新版本探测（轻量：只版本+哈希）。 */
  agreementVersion: ['agreement', 'image_toolbox', 'version'],
  /** 图片工具箱协议全文（版本探测发现不一致时才拉取）。 */
  agreementContent: (version) => ['agreement', 'image_toolbox', 'content', version],
  /** 统一账号协议最新版本。 */
  unifiedAgreement: ['agreement', 'unified', 'latest']
};

let _queryClient = null;

/**
 * 取共享的 QueryClient 实例（惰性创建）。
 * @param {object} [options] 仅在首次创建时生效，后续调用忽略
 * @returns {QueryClient}
 */
export function getQueryClient(options = {}) {
  if (!_queryClient) {
    _queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          // 协议版本探测允许短时间复用内存缓存，避免每次启动都发请求；
          // 具体 query 可按需覆盖 staleTime。
          staleTime: 0,
          retry: 1,
          refetchOnWindowFocus: false
        }
      },
      ...options
    });
  }
  return _queryClient;
}

/**
 * 重置共享实例（仅供测试使用）。
 * @returns {void}
 */
export function resetQueryClient() {
  if (_queryClient) {
    _queryClient.clear();
  }
  _queryClient = null;
}

/**
 * 让协议相关缓存失效（协议热更新覆盖本地文本后调用）。
 * @returns {Promise<void>}
 */
export function invalidateAgreementQueries() {
  return getQueryClient().invalidateQueries({ queryKey: ['agreement'] });
}

/**
 * 清空全部缓存（账号登出/切换时调用，防止跨账号数据串味）。
 *
 * 注意：TanStack Query v5 的 `QueryClient.clear()` 是**同步**方法、返回 undefined，
 * 调用方若写 `clearQueryCache().catch(...)` 会抛
 * "Cannot read properties of undefined (reading 'catch')"。这里显式包一层 Promise，
 * 让本函数契约（@returns Promise）与实际返回值一致，调用方可以安全 `.catch()`。
 * @returns {Promise<void>}
 */
export function clearQueryCache() {
  return Promise.resolve().then(() => {
    getQueryClient().clear();
  });
}

export default getQueryClient;
