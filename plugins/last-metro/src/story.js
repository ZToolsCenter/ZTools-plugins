(function (root) {
  'use strict'

  // A journey through the first three lines has four possible ticket backs.
  // The order of lines and the time on the computer never affect the ending.
  const lines = [
    {
      title: '灯火线', color: '#ffc371', ink: '#903810', punch: '灯',
      stations: [
        {
          title: '晾衣巷',
          text: '电车贴着阳台开过。一件小学校服被风吹进来，袖口还别着半只木夹子。',
          paths: [
            ['翻开衣领', '领口用红线绣着「四〇二」。校服太小，口袋里的月票却已经用了三十年。'],
            ['把校服夹回去', '风把校服送回晾衣绳。整栋楼都睡了，只有四楼第二扇窗亮起来，像有人轻轻眨了下眼。']
          ]
        },
        {
          title: '停电街',
          text: '整条街忽然停了电。台阶边，一只搪瓷灯罩轻轻摇晃。墙上有两行小字。',
          echoes: ['第一行是熟悉的红色针脚绣成的数字。', '那扇窗的余光刚好落在字上。'],
          paths: [
            ['拉一下灯绳', '暖黄的灯泡一闪，照出第二行字。「四楼左手边。钥匙在老地方。」'],
            ['拍两下手', '一盏盏声控灯沿楼梯亮到四楼。左手那扇门下，有人悄悄推出来一把钥匙。']
          ]
        }
      ],
      souvenirs: ['红线与钨丝灯', '红线与旧钥匙', '窗台与钨丝灯', '窗台与旧钥匙']
    },
    {
      title: '回声线', color: '#90d5de', ink: '#135461', punch: '声',
      stations: [
        {
          title: '空站台',
          text: '站台空无一人。你把手搭上铁栏杆，忽然听见金属深处传来一阵敲门声。',
          paths: [
            ['跟着敲一遍', '嗒、嗒，嗒——两短一长。隧道里传来小孩的笑声。「这下你也会开我家的门了。」'],
            ['屏住呼吸听', '一阵拖鞋声由远及近。一个女人隔着很远的夜色答道：「没睡，进来。给你留了门。」']
          ]
        },
        {
          title: '广播室',
          text: '门后摆着一台旧录音机，磁带盒上写着「我的理想，四年二班」。',
          echoes: ['指示灯闪了两短一长。', '一双旧拖鞋整整齐齐地放在桌下。'],
          paths: [
            ['把磁带倒回去', '小孩清了清嗓子。「我长大要开电车。下一站，楼下！妈，这次我没念错吧？」'],
            ['打开话筒', '「喂？」驾驶室的灯亮了。司机隔着玻璃敲了两短一长，笑着说：「小时候的暗号，你也知道？」']
          ]
        }
      ],
      souvenirs: ['暗号与磁带', '暗号与话筒', '拖鞋与磁带', '拖鞋与话筒']
    },
    {
      title: '夜市线', color: '#ff9d86', ink: '#892b21', punch: '面',
      stations: [
        {
          title: '收摊口',
          text: '卷帘门一扇接一扇地落下。卖面的婆婆还在等，炉火把她的白发映成了橘子色。',
          paths: [
            ['帮她叠起板凳', '有把小木凳怎么也叠不进去。凳底刻着歪歪扭扭的一行字。「给夜班留一把。」'],
            ['帮她收碗', '最后一只花碗下面压着把铜钥匙，挂牌上的「402」被摸得发亮。婆婆说：「总有人忘带。」']
          ]
        },
        {
          title: '一人食堂',
          text: '婆婆用长筷子挑起一团细面，往锅沿轻轻磕了两下。「你这碗，吃不吃葱？」',
          echoes: ['她把那把小木凳踢到了你脚边。', '她把钥匙收进围裙，拍了拍口袋。'],
          paths: [
            ['多加一勺葱', '「现在倒都爱吃了。」她给另一只碗也添了一勺，「他小时候，挑葱花能挑到上课铃响。」'],
            ['一点葱也不要', '「跟我儿子小时候一样。」婆婆把葱花都拨到另一只碗里，「长大了，倒天天惦记着这味儿。」']
          ]
        }
      ],
      souvenirs: ['木凳与葱油面', '木凳与清汤面', '钥匙与葱油面', '钥匙与清汤面']
    },
    {
      title: '楼下', color: '#f6dfab', ink: '#67441c', punch: '家',
      stations: [
        {
          title: '楼下',
          text: '司机敲了两短一长，摊前的灯亮了。「四〇二早拆啦。我跑最后一趟，我妈收最后一桌。」婆婆朝你们招手。今晚，她多留了一把凳子。',
          paths: [
            ['坐下吃面', '你们并排坐下，谁都没说话。那只搪瓷灯罩在晚风里摇着。汤喝到底时，你看见碗心有一行小字。「到家了。」'],
            ['替他报一次站', '你按住话筒。「下一站，楼下。有人给您留了灯。」空荡荡的车厢里，几十扇窗户一扇接一扇地亮了。']
          ]
        }
      ],
      souvenirs: ['一碗热汤', '有人留灯']
    }
  ]

  function start() {
    return { v: 1, active: -1, album: [0, 0, 0, 0], rides: [null, null, null, null] }
  }

  function unlocked(state) {
    return state.album.slice(0, 3).every(Boolean)
  }

  function canRide(state, line) {
    return Number.isInteger(line) && line >= 0 && (line < 3 || line === 3 && unlocked(state))
  }

  function restore(raw) {
    const state = start()
    if (!raw || raw.v !== 1 || !Array.isArray(raw.album) || !Array.isArray(raw.rides)) return state
    for (let line = 0; line < 4; line++) {
      if (!canRide(state, line)) continue
      const bits = raw.album[line]
      if (Number.isInteger(bits) && bits >= 0 && bits <= (line === 3 ? 3 : 15)) state.album[line] = bits
      const ride = raw.rides[line]
      if (!ride || !Array.isArray(ride.path) || !ride.path.every(value => value === 0 || value === 1)) continue
      const length = ride.path.length
      const sizes = line === 3 ? [0, 1] : [0, 1, 1, 2]
      if (Number.isInteger(ride.stage) && sizes[ride.stage] === length) {
        state.rides[line] = { stage: ride.stage, path: [...ride.path] }
        if (ride.stage === sizes.length - 1) state.album[line] |= 1 << variant(ride.path)
      }
    }
    if (canRide(state, raw.active) && state.rides[raw.active]) state.active = raw.active
    return state
  }

  function variant(path) {
    return path.reduce((sum, choice) => 2 * sum + choice, 0)
  }

  function decode(line, id) {
    return line === 3 ? [id] : [id >> 1, id & 1]
  }

  function finished(line, ride) {
    return ride.stage === lines[line].stations.length * 2 - 1
  }

  function step(previous, action, value) {
    const state = restore(previous)
    const line = state.active
    if (action === 'ride' && line === -1 && canRide(state, value)) {
      state.active = value
      state.rides[value] ||= { stage: 0, path: [] }
    } else if (line !== -1) {
      const ride = state.rides[line]
      if (action === 'home' || (action === 'next' && finished(line, ride))) {
        if (finished(line, ride)) state.rides[line] = null
        state.active = -1
      } else if (action === 'choose' && (value === 0 || value === 1) && ride.stage % 2 === 0) {
        ride.path.push(value)
        ride.stage++
        if (finished(line, ride)) state.album[line] |= 1 << variant(ride.path)
      } else if (action === 'next' && ride.stage === 1) {
        ride.stage++
      }
    }
    return state
  }

  const story = { lines, start, restore, step, variant, decode, unlocked, finished }
  if (typeof module !== 'undefined' && module.exports) module.exports = story
  if (root) root.MetroStory = story
})(typeof window === 'undefined' ? null : window)
