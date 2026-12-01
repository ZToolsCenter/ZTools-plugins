export type ContentKind = "url" | "wifi" | "email" | "text";

export interface ParsedContent {
  /** 原始二维码内容 */
  raw: string;
  /** 内容类型 */
  kind: ContentKind;
  /** 是否允许用系统浏览器直接打开（仅允许 http/https） */
  isOpenableUrl: boolean;
  /** 用于展示的类型中文标签 */
  label: string;
  /** 若为 URL，提取域名方便快速辨识 */
  host?: string;
}

/**
 * 解析二维码文本内容的类型与安全性
 */
export function parseQrContent(raw: string): ParsedContent {
  const trimmed = raw.trim();

  // 仅放行 http / https 协议，防止 javascript:、file: 等危险协议被外部打开
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return {
          raw: trimmed,
          kind: "url",
          isOpenableUrl: true,
          label: "链接",
          host: parsed.host
        };
      }
    } catch {
      // 解析失败时降级为纯文本
    }
  }

  if (/^WIFI:/i.test(trimmed)) {
    return {
      raw: trimmed,
      kind: "wifi",
      isOpenableUrl: false,
      label: "Wi-Fi"
    };
  }

  if (/^mailto:/i.test(trimmed)) {
    return {
      raw: trimmed,
      kind: "email",
      isOpenableUrl: false,
      label: "邮箱"
    };
  }

  return {
    raw,
    kind: "text",
    isOpenableUrl: false,
    label: "文本"
  };
}
