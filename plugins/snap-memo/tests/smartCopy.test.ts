import { describe, expect, it } from 'vitest'
import { detectSmart, detectSmartAll, resolveMatches, splitTextByMatches } from '../src/core/smartCopy/detect'
import { urlRecognizer } from '../src/core/smartCopy/recognizers/url'
import { emailRecognizer } from '../src/core/smartCopy/recognizers/email'
import { phoneRecognizer } from '../src/core/smartCopy/recognizers/phone'
import { ipRecognizer } from '../src/core/smartCopy/recognizers/ip'
import { hostPortRecognizer } from '../src/core/smartCopy/recognizers/hostPort'
import { datetimeRecognizer } from '../src/core/smartCopy/recognizers/datetime'
import { filePathRecognizer } from '../src/core/smartCopy/recognizers/filePath'
import { commandRecognizer } from '../src/core/smartCopy/recognizers/command'
import { tokenRecognizer } from '../src/core/smartCopy/recognizers/token'
import { otpRecognizer } from '../src/core/smartCopy/recognizers/otp'
import { trackingRecognizer } from '../src/core/smartCopy/recognizers/tracking'
import { keyValueRecognizer } from '../src/core/smartCopy/recognizers/keyValue'
import { mixedRecognizer } from '../src/core/smartCopy/recognizers/mixed'
import type { SmartCopyType } from '../src/core/smartCopy/types'
import type { SmartMatch } from '../src/core/smartCopy/types'

/** 提取命中文本列表（并断言 text 与原文切片一致的不变量）。 */
function texts(text: string, matches: SmartMatch[]): string[] {
  return matches.map((m) => {
    expect(text.slice(m.start, m.end)).toBe(m.text)
    return m.text
  })
}

describe('urlRecognizer URL 识别', () => {
  it('正例：带协议地址与查询串', () => {
    const s = '文档见 https://example.com/a?b=1&c=2 请查收'
    expect(texts(s, urlRecognizer.recognize(s))).toEqual(['https://example.com/a?b=1&c=2'])
  })

  it('正例：www 前缀地址（含路径）', () => {
    const s = '官网 www.example.com/help 页面'
    expect(texts(s, urlRecognizer.recognize(s))).toEqual(['www.example.com/help'])
  })

  it('反例：裸域名与普通文本不识别', () => {
    expect(urlRecognizer.recognize('示例 example.com 裸域名')).toEqual([])
    expect(urlRecognizer.recognize('这不是地址也不是链接')).toEqual([])
  })

  it('边界：句末标点剥离（中文全角与英文句点）', () => {
    const s = '访问 https://a.com/x，谢谢。'
    expect(texts(s, urlRecognizer.recognize(s))).toEqual(['https://a.com/x'])
    const s2 = '见 https://a.com.'
    expect(texts(s2, urlRecognizer.recognize(s2))).toEqual(['https://a.com'])
  })

  it('边界：前方紧贴字母数字不截（宁可漏识别）', () => {
    expect(urlRecognizer.recognize('foohttps://a.com')).toEqual([])
  })

  it('边界：括号包裹不吞括号', () => {
    const s = '(https://a.com/x)'
    expect(texts(s, urlRecognizer.recognize(s))).toEqual(['https://a.com/x'])
  })
})

describe('emailRecognizer 邮箱识别', () => {
  it('正例：含点号与加号标签、多级 TLD', () => {
    const s = '发送到 user.name+tag@example.co.jp 即可'
    expect(texts(s, emailRecognizer.recognize(s))).toEqual(['user.name+tag@example.co.jp'])
  })

  it('反例：TLD 过短或缺失', () => {
    expect(emailRecognizer.recognize('邮箱 a@b 不完整')).toEqual([])
    expect(emailRecognizer.recognize('没有邮箱地址')).toEqual([])
  })

  it('边界：紧邻中文仍可命中，后接标点剥离', () => {
    const s = '联系a@example.com。'
    expect(texts(s, emailRecognizer.recognize(s))).toEqual(['a@example.com'])
  })

  it('边界：命中后紧跟本地部字符视为被吞并，放弃（宁可漏）', () => {
    expect(emailRecognizer.recognize('abc@example.com1')).toEqual([])
  })
})

describe('phoneRecognizer 手机号识别', () => {
  it('正例：11 位手机号', () => {
    const s = '手机 13800138000 收'
    expect(texts(s, phoneRecognizer.recognize(s))).toEqual(['13800138000'])
  })

  it('正例：3-4-4 分组与 +86 前缀（前缀一并复制）', () => {
    expect(texts('138 0013 8000', phoneRecognizer.recognize('138 0013 8000'))).toEqual(['138 0013 8000'])
    expect(texts('138-0013-8000', phoneRecognizer.recognize('138-0013-8000'))).toEqual(['138-0013-8000'])
    expect(texts('+86 13800138000', phoneRecognizer.recognize('+86 13800138000'))).toEqual(['+86 13800138000'])
  })

  it('反例：非手机号段与固话', () => {
    expect(phoneRecognizer.recognize('座机 010-12345678')).toEqual([])
    expect(phoneRecognizer.recognize('编号 12345678901')).toEqual([])
  })

  it('边界：嵌在长数字串中不截（宁可漏）', () => {
    expect(phoneRecognizer.recognize('订单 113800138000123 共 15 位')).toEqual([])
    expect(phoneRecognizer.recognize('138001380001 尾多一位')).toEqual([])
  })
})

describe('ipRecognizer IP 地址识别', () => {
  it('正例：IPv4 与 255 边界', () => {
    expect(texts('服务器 192.168.1.1 上', ipRecognizer.recognize('服务器 192.168.1.1 上'))).toEqual(['192.168.1.1'])
    expect(texts('255.255.255.255', ipRecognizer.recognize('255.255.255.255'))).toEqual(['255.255.255.255'])
  })

  it('正例：IPv6 含 :: 压缩与 8 组全写', () => {
    expect(texts('地址 2001:db8::1 备用', ipRecognizer.recognize('地址 2001:db8::1 备用'))).toEqual(['2001:db8::1'])
    expect(ipRecognizer.recognize('全写 2001:0db8:85a3:0000:0000:8a2e:0370:7334 命中').length).toBe(1)
  })

  it('反例：八位组越界与版本号形态', () => {
    expect(ipRecognizer.recognize('非法 256.1.1.1 地址')).toEqual([])
    expect(ipRecognizer.recognize('版本 v1.2.3.4 发布')).toEqual([])
    expect(ipRecognizer.recognize('多段 1.2.3.4.5 数字')).toEqual([])
  })

  it('边界：时间与 MAC 地址不误报', () => {
    expect(ipRecognizer.recognize('时间 12:30 开始')).toEqual([])
    expect(ipRecognizer.recognize('MAC 00:1A:2B:3C:4D:5E 结束')).toEqual([])
  })
})

describe('hostPortRecognizer 主机端口识别', () => {
  it('正例：域名、localhost 与 IP host', () => {
    expect(texts('api.example.com:8080', hostPortRecognizer.recognize('api.example.com:8080'))).toEqual([
      'api.example.com:8080'
    ])
    expect(texts('本地 localhost:3000 启动', hostPortRecognizer.recognize('本地 localhost:3000 启动'))).toEqual([
      'localhost:3000'
    ])
    expect(texts('192.168.1.1:8080', hostPortRecognizer.recognize('192.168.1.1:8080'))).toEqual(['192.168.1.1:8080'])
  })

  it('反例：端口越界与无点号 host', () => {
    expect(hostPortRecognizer.recognize('端口超限 a.com:70000')).toEqual([])
    expect(hostPortRecognizer.recognize('错误码 error:404')).toEqual([])
    expect(hostPortRecognizer.recognize('比例 2:3 不匹配')).toEqual([])
  })

  it('边界：邮箱冒号后缀不识别（排除 user@ 前缀）', () => {
    expect(hostPortRecognizer.recognize('邮件 user@example.com:8080 结束')).toEqual([])
  })
})

describe('datetimeRecognizer 日期时间识别', () => {
  it('正例：日期+时间整体命中（重叠候选交由编排层消歧取最长）', () => {
    expect(
      texts('会议 2024-11-15 14:30 开始', datetimeRecognizer.recognize('会议 2024-11-15 14:30 开始'))
    ).toEqual(['2024-11-15 14:30', '2024-11-15', '14:30'])
    expect(
      texts('发布 2024/11/15 09:05:30 上线', datetimeRecognizer.recognize('发布 2024/11/15 09:05:30 上线'))
    ).toEqual(['2024/11/15 09:05:30', '2024/11/15', '09:05:30'])
    expect(texts('ISO 2024-11-15T14:30:25Z', datetimeRecognizer.recognize('ISO 2024-11-15T14:30:25Z'))).toEqual([
      '2024-11-15T14:30:25',
      '2024-11-15',
      '14:30:25'
    ])
  })

  it('正例：纯日期（横线/斜线/点号分隔）与中文日期', () => {
    expect(texts('截止 2024-11-15 提交', datetimeRecognizer.recognize('截止 2024-11-15 提交'))).toEqual(['2024-11-15'])
    expect(texts('结算 2024/11/15 到账', datetimeRecognizer.recognize('结算 2024/11/15 到账'))).toEqual(['2024/11/15'])
    expect(texts('版本 2024.11.15 发布', datetimeRecognizer.recognize('版本 2024.11.15 发布'))).toEqual(['2024.11.15'])
    expect(texts('生日 2024年11月15日 聚餐', datetimeRecognizer.recognize('生日 2024年11月15日 聚餐'))).toEqual([
      '2024年11月15日'
    ])
    expect(texts('提醒 11月15号 交房租', datetimeRecognizer.recognize('提醒 11月15号 交房租'))).toEqual(['11月15号'])
  })

  it('正例：纯时间与中文时刻', () => {
    expect(texts('开会 14:30 别迟到', datetimeRecognizer.recognize('开会 14:30 别迟到'))).toEqual(['14:30'])
    expect(texts('打卡 09:05:30 上班', datetimeRecognizer.recognize('打卡 09:05:30 上班'))).toEqual(['09:05:30'])
    expect(texts('下午 2点30分 开会', datetimeRecognizer.recognize('下午 2点30分 开会'))).toEqual(['2点30分'])
  })

  it('反例：非法数值与短形态', () => {
    expect(datetimeRecognizer.recognize('越界 2024-13-40 日期')).toEqual([])
    expect(texts('非法 2024-11-15 25:61', datetimeRecognizer.recognize('非法 2024-11-15 25:61'))).toEqual(['2024-11-15'])
    expect(datetimeRecognizer.recognize('2位年份 24-11-15 不识别')).toEqual([])
    expect(datetimeRecognizer.recognize('短语 2点5折 不误报')).toEqual([])
  })

  it('边界：嵌在数字串中不截，IP/比例/端口形态不误报', () => {
    expect(datetimeRecognizer.recognize('订单 20241115001 编号')).toEqual([])
    expect(datetimeRecognizer.recognize('版本 v1.2.3 尾接数字 2024-11-155')).toEqual([])
    expect(datetimeRecognizer.recognize('比例 2:3 不匹配')).toEqual([])
    expect(datetimeRecognizer.recognize('端口 a.com:8080')).toEqual([])
    expect(datetimeRecognizer.recognize('时间 12:30:45:67 异常串')).toEqual([])
  })

  it('边界：句末标点不吞（日期后接中文标点自然截断）', () => {
    const s = '截止 2024-11-15。'
    expect(texts(s, datetimeRecognizer.recognize(s))).toEqual(['2024-11-15'])
  })
})

describe('filePathRecognizer 文件路径识别', () => {
  it('正例：Unix 绝对路径与 Windows/UNC/用户目录', () => {
    expect(texts('配置在 /etc/nginx/nginx.conf 生效', filePathRecognizer.recognize('配置在 /etc/nginx/nginx.conf 生效'))).toEqual([
      '/etc/nginx/nginx.conf'
    ])
    expect(texts('C:\\Users\\me\\report.docx', filePathRecognizer.recognize('C:\\Users\\me\\report.docx'))).toEqual([
      'C:\\Users\\me\\report.docx'
    ])
    expect(texts('\\\\nas\\share\\build.log', filePathRecognizer.recognize('\\\\nas\\share\\build.log'))).toEqual([
      '\\\\nas\\share\\build.log'
    ])
    expect(texts('备份 ~/Documents/notes.md 里', filePathRecognizer.recognize('备份 ~/Documents/notes.md 里'))).toEqual([
      '~/Documents/notes.md'
    ])
  })

  it('正例：无扩展名但多级目录', () => {
    expect(texts('看 /etc/hosts 与 /usr/local/bin', filePathRecognizer.recognize('看 /etc/hosts 与 /usr/local/bin'))).toEqual([
      '/etc/hosts',
      '/usr/local/bin'
    ])
  })

  it('反例：中文斜杠文本、相对路径与单级无扩展名', () => {
    expect(filePathRecognizer.recognize('二者 和/或 均可')).toEqual([])
    expect(filePathRecognizer.recognize('相对 a/b/c 路径')).toEqual([])
    expect(filePathRecognizer.recognize('单级 /etc 目录')).toEqual([])
  })

  it('边界：句末句号剥离但保留扩展名', () => {
    const s = '文件 /tmp/a.txt。'
    expect(texts(s, filePathRecognizer.recognize(s))).toEqual(['/tmp/a.txt'])
  })

  it('边界：URL 的路径部分不误报（前方为域名字母）', () => {
    expect(filePathRecognizer.recognize('见 https://a.com/foo/bar')).toEqual([])
  })
})

describe('commandRecognizer 命令行识别', () => {
  it('正例：常见命令整行命中', () => {
    expect(texts('npm install vite', commandRecognizer.recognize('npm install vite'))).toEqual(['npm install vite'])
    expect(texts('pip install -r requirements.txt', commandRecognizer.recognize('pip install -r requirements.txt'))).toEqual([
      'pip install -r requirements.txt'
    ])
  })

  it('正例：提示符前缀剥离（$、#、PS、cmd）', () => {
    expect(texts('$ git commit -m "fix"', commandRecognizer.recognize('$ git commit -m "fix"'))).toEqual([
      'git commit -m "fix"'
    ])
    expect(texts('# sudo rm -rf /tmp/x', commandRecognizer.recognize('# sudo rm -rf /tmp/x'))).toEqual(['sudo rm -rf /tmp/x'])
    expect(texts('PS D:\\> kubectl get pods', commandRecognizer.recognize('PS D:\\> kubectl get pods'))).toEqual([
      'kubectl get pods'
    ])
  })

  it('反例：命令名后接中文正文、非行首命令', () => {
    expect(commandRecognizer.recognize('git 提交一下代码')).toEqual([])
    expect(commandRecognizer.recognize('先执行 npm install 再看结果')).toEqual([])
    expect(commandRecognizer.recognize('普通文字一行')).toEqual([])
  })

  it('边界：多行文本只命中命令行', () => {
    const s = '说明文字\nnpm run build\n结尾'
    expect(texts(s, commandRecognizer.recognize(s))).toEqual(['npm run build'])
  })

  it('边界：句末标点剥离', () => {
    const s = 'npm run dev.'
    expect(texts(s, commandRecognizer.recognize(s))).toEqual(['npm run dev'])
  })
})

describe('tokenRecognizer 密钥/哈希识别', () => {
  it('正例：品牌前缀密钥（sk-/ghp_/JWT/AKIA）全部标记敏感', () => {
    const s = 'key sk-abc123DEFghijklmnopQR 共用'
    const matches = tokenRecognizer.recognize(s)
    expect(texts(s, matches)).toEqual(['sk-abc123DEFghijklmnopQR'])
    expect(matches.every((m) => m.sensitive)).toBe(true)
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c'
    expect(tokenRecognizer.recognize(jwt).length).toBe(1)
  })

  it('正例：通用长串（UUID/哈希）要求字母数字混排', () => {
    const s = 'uuid 550e8400-e29b-41d4-a716-446655440000 记录'
    expect(tokenRecognizer.recognize(s).length).toBe(1)
  })

  it('反例：纯字母长单词与纯数字长编号', () => {
    expect(tokenRecognizer.recognize('长单词 supercalifragilisticexpialidocious 结束')).toEqual([])
    expect(tokenRecognizer.recognize('编号 12345678901234567890123456789012 结束')).toEqual([])
  })

  it('边界：task- 前缀不误截出 sk-', () => {
    const s = 'task-abcdefgh1234567890abcdefgh'
    expect(texts(s, tokenRecognizer.recognize(s))).not.toContain('sk-abcdefgh1234567890abcdefgh')
  })
})

describe('otpRecognizer 验证码识别', () => {
  it('正例：中英文关键词 + 4-8 位数字', () => {
    expect(texts('验证码 882134，5 分钟内有效', otpRecognizer.recognize('验证码 882134，5 分钟内有效'))).toEqual(['882134'])
    expect(texts('code: 4821', otpRecognizer.recognize('code: 4821'))).toEqual(['4821'])
    expect(texts('Your code is 482134 ok', otpRecognizer.recognize('Your code is 482134 ok'))).toEqual(['482134'])
  })

  it('反例：无关键词的数字与手机号不算验证码', () => {
    expect(otpRecognizer.recognize('订单号 20241115 号')).toEqual([])
    expect(otpRecognizer.recognize('验证码 13800138000 收')).toEqual([])
  })

  it('边界：关键词后无足够位数不命中', () => {
    expect(otpRecognizer.recognize('验证码 5 分钟后过期')).toEqual([])
    expect(otpRecognizer.recognize('验证码 12')).toEqual([])
  })
})

describe('trackingRecognizer 单号识别', () => {
  it('正例：关键词 + 字母前缀单号/纯数字单号/取件码', () => {
    expect(texts('快递单号 SF1234567890123 已发货', trackingRecognizer.recognize('快递单号 SF1234567890123 已发货'))).toEqual([
      'SF1234567890123'
    ])
    expect(texts('订单号：20241115001', trackingRecognizer.recognize('订单号：20241115001'))).toEqual(['20241115001'])
    expect(texts('取件码 8821', trackingRecognizer.recognize('取件码 8821'))).toEqual(['8821'])
  })

  it('反例：短语与无数字编号', () => {
    expect(trackingRecognizer.recognize('快递费 25 元')).toEqual([])
    expect(trackingRecognizer.recognize('单号 ABCDEF 待查')).toEqual([])
  })

  it('边界：编号过长（21 位以上）不命中', () => {
    expect(trackingRecognizer.recognize('单号 123456789012345678901 异常')).toEqual([])
  })
})

describe('keyValueRecognizer 键值对识别', () => {
  it('正例：中英文键的值部分', () => {
    expect(texts('账号：zhangsan123', keyValueRecognizer.recognize('账号：zhangsan123'))).toEqual(['zhangsan123'])
    expect(texts('地址：北京市朝阳区某某路 5 号', keyValueRecognizer.recognize('地址：北京市朝阳区某某路 5 号'))).toEqual([
      '北京市朝阳区某某路 5 号'
    ])
  })

  it('正例：密码类值标记敏感', () => {
    const matches = keyValueRecognizer.recognize('password: abc123')
    expect(texts('password: abc123', matches)).toEqual(['abc123'])
    expect(matches[0].sensitive).toBe(true)
  })

  it('反例：空值、超短值与未知键', () => {
    expect(keyValueRecognizer.recognize('密码：')).toEqual([])
    expect(keyValueRecognizer.recognize('密码：x')).toEqual([])
    expect(keyValueRecognizer.recognize('用法：先初始化再启动')).toEqual([])
  })

  it('边界：多空格视为排版边界截断值', () => {
    const s = '账号：zhangsan  备注：无'
    expect(texts(s, keyValueRecognizer.recognize(s))).toEqual(['zhangsan'])
  })
})

describe('mixedRecognizer 单行串识别（兜底）', () => {
  it('正例：行内片段（≥6 位，英数/纯数字/纯英文）', () => {
    expect(texts('许可码 AB3F-9K2M-XX10 激活', mixedRecognizer.recognize('许可码 AB3F-9K2M-XX10 激活'))).toEqual([
      'AB3F-9K2M-XX10'
    ])
    expect(texts('账号 user_2024#01 备用', mixedRecognizer.recognize('账号 user_2024#01 备用'))).toEqual(['user_2024#01'])
    expect(texts('编号 12345678 待查', mixedRecognizer.recognize('编号 12345678 待查'))).toEqual(['12345678'])
    expect(texts('集群 kubernetes 部署', mixedRecognizer.recognize('集群 kubernetes 部署'))).toEqual(['kubernetes'])
    expect(texts('域名 example.com 备案', mixedRecognizer.recognize('域名 example.com 备案'))).toEqual(['example.com'])
  })

  it('正例：整行独立片段不限长度（单独占一行即视为待复制）', () => {
    expect(texts('备注\n1234\n结尾', mixedRecognizer.recognize('备注\n1234\n结尾'))).toEqual(['1234'])
    expect(texts('hello\n', mixedRecognizer.recognize('hello\n'))).toEqual(['hello'])
    expect(texts('v2.0\n其它', mixedRecognizer.recognize('v2.0\n其它'))).toEqual(['v2.0'])
    expect(texts('2024\n年份单独一行', mixedRecognizer.recognize('2024\n年份单独一行'))).toEqual(['2024'])
    expect(texts('  882134  \n下一行', mixedRecognizer.recognize('  882134  \n下一行'))).toEqual(['882134'])
    const longRun = `abc1${'x9'.repeat(60)}`
    expect(texts(`${longRun}\n`, mixedRecognizer.recognize(`${longRun}\n`))).toEqual([longRun])
  })

  it('反例：行内短片段（<6）、纯符号分隔线、同一字符重复行', () => {
    expect(mixedRecognizer.recognize('编号 1234 待查')).toEqual([])
    expect(mixedRecognizer.recognize('普通 hello world 文本')).toEqual([])
    expect(mixedRecognizer.recognize('年份 2024 年发布')).toEqual([])
    expect(mixedRecognizer.recognize('分隔\n---\n分隔')).toEqual([])
    expect(mixedRecognizer.recognize('星号\n***\n分隔')).toEqual([])
    expect(mixedRecognizer.recognize('下划线\n______\n分隔')).toEqual([])
    expect(mixedRecognizer.recognize('重复\n111111\n一行')).toEqual([])
    expect(mixedRecognizer.recognize('列表\n1.\n结尾')).toEqual([])
  })

  it('边界：整行尾部行文标点剥离', () => {
    expect(texts('编码行\nAB12CD,\n结尾', mixedRecognizer.recognize('编码行\nAB12CD,\n结尾'))).toEqual(['AB12CD'])
    expect(texts('标识行\nXY99ZZ。\n', mixedRecognizer.recognize('标识行\nXY99ZZ。\n'))).toEqual(['XY99ZZ'])
    expect(texts('版本行\nv2.0.\n', mixedRecognizer.recognize('版本行\nv2.0.\n'))).toEqual(['v2.0'])
  })

  it('边界：MAC 地址由兜底接住（IPv6 识别器排除的形态）', () => {
    expect(texts('MAC 00:1A:2B:3C:4D:5E 结束', mixedRecognizer.recognize('MAC 00:1A:2B:3C:4D:5E 结束'))).toEqual([
      '00:1A:2B:3C:4D:5E'
    ])
  })

  it('编排：与专用识别器重叠时让位，只补空隙', () => {
    const s = '官网 https://a.com/x 与 账号：zhangsan2024'
    const matches = detectSmart(s)
    expect(matches.find((m) => m.type === 'mixed')).toBeUndefined()
    expect(matches.map((m) => m.type)).toEqual(['url', 'keyValue'])
  })
})

describe('detectSmart 编排与消歧', () => {
  it('正例：混合内容按类型命中', () => {
    const s = '服务器 192.168.1.1，手机 13800138000，配置 /etc/nginx/nginx.conf'
    const matches = detectSmart(s)
    expect(matches.map((m) => m.type).sort()).toEqual(['filePath', 'ip', 'phone'])
  })

  it('消歧：日期+时间整体优先于其内部的日期/时间', () => {
    const s = '会议 2024-11-15 14:30 开始'
    const matches = detectSmart(s)
    expect(matches).toHaveLength(1)
    expect(matches[0].type).toBe('datetime')
    expect(matches[0].text).toBe('2024-11-15 14:30')
  })

  it('消歧：URL 整体优先于内部的 host:port', () => {
    const s = '地址 http://api.example.com:8080/v1'
    const matches = detectSmart(s)
    expect(matches).toHaveLength(1)
    expect(matches[0].type).toBe('url')
  })

  it('消歧：IP:port 整体优先于单独 IP（同起点高置信度胜出）', () => {
    const s = '服务 192.168.1.1:8080 在跑'
    const matches = detectSmart(s)
    expect(matches).toHaveLength(1)
    expect(matches[0].type).toBe('hostPort')
  })

  it('消歧：键值对值为邮箱时邮箱识别器胜出', () => {
    const s = '邮箱：user@example.com'
    const matches = detectSmart(s)
    expect(matches).toHaveLength(1)
    expect(matches[0].type).toBe('email')
  })

  it('过滤：只启用部分类型时其余不返回，且不压制其他类型', () => {
    const s = '地址 http://api.example.com:8080/v1'
    const onlyHostPort = detectSmart(s, new Set<SmartCopyType>(['hostPort']))
    expect(onlyHostPort).toHaveLength(1)
    expect(onlyHostPort[0].type).toBe('hostPort')
    const none = detectSmart(s, new Set<SmartCopyType>(['email']))
    expect(none).toEqual([])
  })

  it('缓存：同一段文本重复识别复用同一结果', () => {
    const s = '缓存测试 13800138000'
    expect(detectSmartAll(s)).toBe(detectSmartAll(s))
  })

  it('边界：空文本与超长文本不识别', () => {
    expect(detectSmart('')).toEqual([])
    expect(detectSmart('x'.repeat(4001))).toEqual([])
  })
})

describe('resolveMatches 重叠消歧', () => {
  it('互不重叠时全部保留；重叠时高置信度/更长/注册序靠前者胜出', () => {
    const a: SmartMatch = { type: 'url', start: 0, end: 10, text: '0123456789', confidence: 0.9 }
    const b: SmartMatch = { type: 'kv' as SmartCopyType, start: 0, end: 10, text: '0123456789', confidence: 0.8 }
    expect(resolveMatches([b, a])).toEqual([a])
    const c: SmartMatch = { type: 'email', start: 4, end: 12, text: '45678901', confidence: 0.95 }
    expect(resolveMatches([a, c]).map((m) => m.type)).toEqual(['url'])
  })
})

describe('splitTextByMatches 按命中切段', () => {
  it('普通段与命中段交替，覆盖全文且无遗漏', () => {
    const s = '前缀 13800138000 中缀 /etc/hosts 尾'
    const matches = detectSmart(s)
    const parts = splitTextByMatches(s, matches)
    expect(parts.map((p) => p.text).join('')).toBe(s)
    expect(parts.filter((p) => p.match).length).toBe(matches.length)
  })

  it('无命中时整段为普通文本', () => {
    expect(splitTextByMatches('普通文本', [])).toEqual([{ text: '普通文本', match: null }])
  })
})
