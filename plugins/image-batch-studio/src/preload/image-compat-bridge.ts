import { convertDngToCompatibleImage, isDngPath } from "./dng-bridge";
import {
  convertHeicToCompatibleTiff,
  isHeicPath,
  isHeicSecurityLimitError
} from "./heic-bridge";
import { sharp } from "./sharp-runtime";

export interface PreparedInput {
  effectivePath: string;
}

/**
 * 统一格式兼容调度器：确保 DNG / 受限 HEIC 等输入图像能够被 Sharp 安全打开。
 */
export async function prepareCompatibleImageInput(
  filePath: string,
  sharpInputOptions?: Parameters<typeof sharp>[1]
): Promise<PreparedInput> {
  if (isDngPath(filePath)) {
    const compatiblePath = await convertDngToCompatibleImage(filePath);
    return { effectivePath: compatiblePath };
  }

  if (!isHeicPath(filePath)) {
    return { effectivePath: filePath };
  }

  // 预检：测试是否会被 libheif security limits 拦截
  let needsCompat = false;
  try {
    await sharp(filePath, sharpInputOptions).metadata();
  } catch (err) {
    if (isHeicSecurityLimitError(err)) {
      needsCompat = true;
    } else {
      throw err;
    }
  }

  if (!needsCompat) {
    return { effectivePath: filePath };
  }

  const compatiblePath = await convertHeicToCompatibleTiff(filePath);
  return { effectivePath: compatiblePath };
}
