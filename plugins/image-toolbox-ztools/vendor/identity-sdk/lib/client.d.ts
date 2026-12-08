/**
 * Teaven Identity SDK 主客户端
 */
import type { TeavenIdentityClientOptions, OAuthRedirectResponse, UserInfo, UpdateUserInfoPayload, MiniProgramProfile } from "./types.js";
/**
 * Teaven Identity 客户端
 */
export declare class TeavenIdentityClient {
    private baseUrl;
    private clientId;
    private storage;
    private requestAdapter;
    private storagePrefix;
    private timeout;
    private refreshThreshold;
    private accessToken;
    private refreshToken;
    private refreshPromise;
    constructor(options: TeavenIdentityClientOptions);
    /** 获取存储键名 */
    private getStorageKey;
    /**
     * 创建超时控制器。
     * 浏览器/Node 等有 AbortController 的环境用 signal 实现超时；
     * 小程序等宿主没有 AbortController（回调式请求 API 也不支持 signal），
     * 此时退化为不挂 signal、不在 SDK 层计时——超时兜底经 timeoutMs 交给
     * Taro/uni 等适配器透传给宿主请求的 timeout 参数，避免直接崩溃。
     */
    private createTimeoutController;
    /** 初始化，从存储中加载 token */
    init(): Promise<void>;
    /** 获取当前 access token */
    getAccessToken(): string | null;
    /** 获取当前用户信息（兼容 fetchProfile 别名） */
    fetchProfile(): Promise<UserInfo | null>;
    /** 检查是否已登录（token 存在且未过期） */
    isLoggedIn(): boolean;
    /** 检查是否已认证 — 异步检查 token 有效性（含过期时间） */
    isAuthenticated(): Promise<boolean>;
    /** 获取当前 refresh token */
    getRefreshToken(): string | null;
    /** 保存 token */
    private saveTokens;
    /** 清除 token */
    private clearTokens;
    /**
     * 从后端 ApiResponse 包装中提取 data 字段。
     * 后端所有响应格式为 { code, message, data, timestamp }。
     */
    private unwrapResponse;
    /**
     * 发送认证请求。
     *
     * @param path API 路径（不含 baseUrl，以 / 开头）
     * @param method HTTP 方法
     * @param body 请求体
     * @param skipAuthRefresh 是否跳过自动 token 刷新（内部使用，避免无限循环）
     */
    private request;
    /**
     * 确保在并发场景下只刷新一次 token。
     * 如果有多个请求同时 401，它们会共享同一个 refresh promise。
     */
    private ensureFreshToken;
    /** 实际执行 token 刷新 */
    private doRefreshToken;
    /** 刷新 access token（公开方法） */
    refreshAccessToken(): Promise<void>;
    /** 退出登录 */
    logout(): Promise<void>;
    /** 请求 magic link 登录邮件 */
    requestMagicLink(email: string): Promise<boolean>;
    /**
     * 验证 magic link token，登录成功后保存 token。
     * 这是浏览器跳转到 /auth/magic-link/verify?token=xxx 后，
     * 前端可以通过 SDK 调用此方法完成登录。
     */
    verifyMagicLink(token: string): Promise<UserInfo>;
    /**
     * 用 7 位短验证码登录（码即凭证）。
     *
     * 邮件里下发的 7 位验证码可直接输入完成登录，与点邮件链接 ?code= 效果相同。
     * 字符集去掉了易混淆字符（0/O/1/l/I），输入大小写不敏感。
     */
    verifyMagicCode(code: string): Promise<UserInfo>;
    /** 获取 OAuth 授权 URL */
    getOAuthRedirectUrl(provider: string): Promise<OAuthRedirectResponse>;
    /**
     * 处理 OAuth 回调。
     * 浏览器从 OAuth provider 重定向回来后，前端提取 code 和 state 调用此方法。
     */
    handleOAuthCallback(provider: string, code: string, state: string): Promise<UserInfo>;
    /** 密码登录 */
    loginWithPassword(account: string, password: string): Promise<UserInfo>;
    /** uTools 一键登录 */
    loginWithUTools(accessToken: string): Promise<UserInfo>;
    /**
     * 微信小程序登录。
     * 传入 wx.login() 获取的临时登录凭证 code（5 分钟有效、一次性），
     * 后端用接入方配置的 AppID/AppSecret 调 jscode2session 完成校验。
     *
     * profile：可选，客户端收集到的昵称/头像（如「头像昵称填写能力」的数据），
     * 仅在新用户注册时落库，已有账号登录不会覆盖。
     */
    loginWithWechatMiniProgram(code: string, profile?: MiniProgramProfile): Promise<UserInfo>;
    /**
     * 抖音小程序登录。
     * 传入 tt.login() 获取的临时登录凭证 code（一次性，约 5 分钟有效），
     * 后端用接入方配置的 AppID/AppSecret 调抖音 code2session 完成校验。
     * 匿名登录不支持：用户未完成抖音授权时会收到校验失败错误，
     * 需引导用户完成抖音登录授权后重试。
     *
     * profile：可选，客户端经「获取用户抖音信息」授权拿到的昵称/头像
     * （tt.getUserInfo 返回的 userInfo.nickName/avatarUrl，注意过滤未授权
     * 时的匿名数据），仅在新用户注册时落库，已有账号登录不会覆盖。
     */
    loginWithDouyinMiniProgram(code: string, profile?: MiniProgramProfile): Promise<UserInfo>;
    /** 邮箱注册 */
    register(email: string, code: string): Promise<UserInfo>;
    /** 获取当前用户信息 */
    getUserInfo(): Promise<UserInfo>;
    /** 更新当前用户信息（后端使用 PATCH） */
    updateUserInfo(data: UpdateUserInfoPayload): Promise<UserInfo>;
}
