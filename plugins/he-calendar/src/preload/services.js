import {
  getDateInfo,
  getAlmanac,
  getFestivals,
  searchNextFestival,
  getShichen,
} from '../shared/calendar-core.js'
import { getPluginApi } from '../shared/plugin-runtime.js'

// ============================================================
// 工具注册
// ============================================================

/**
 * get_date_info — 完整日历信息
 */
const pluginApi = getPluginApi()

pluginApi?.registerTool?.('get_date_info', getDateInfo)

/**
 * get_almanac — 黄历宜忌
 */
pluginApi?.registerTool?.('get_almanac', getAlmanac)

/**
 * get_festivals — 日期范围内的节日
 */
pluginApi?.registerTool?.('get_festivals', getFestivals)

/**
 * search_next_festival — 查找下一个指定节日
 */
pluginApi?.registerTool?.('search_next_festival', searchNextFestival)

pluginApi?.registerTool?.('get_shichen', getShichen)
