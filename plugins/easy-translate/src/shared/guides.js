import Shepherd from 'shepherd.js'
import { readPreference, writePreference } from './preferences'

let currentGuide

export function startGuide(step, preferenceKey) {
  const guide = new Shepherd.Tour({
    useModalOverlay: true,
    defaultStepOptions: {
      scrollTo: false,
      modalOverlayOpeningPadding: 2,
      modalOverlayOpeningRadius: 4,
      canClickTarget: false,
    },
  })
  guide.addStep({
    ...step,
    buttons: [
      {
        text: '关闭',
        action() {
          if (preferenceKey && !readPreference(preferenceKey)) {
            writePreference(preferenceKey, Date.now())
          }
          return this.cancel()
        },
      },
    ],
  })
  currentGuide = guide
  guide.start()
}

export function stopGuide() {
  currentGuide?.cancel()
}

export function welcomeGuide() {
  startGuide(
    {
      id: 'firstUseMain',
      title: '欢迎使用易翻😁',
      text: '初次使用, 应该点击这里去配置一下服务哦~',
      attachTo: { element: '#setting-wrapper', on: 'left' },
      classes: 'guide_wrapper',
    },
    'firstUseMain',
  )
}

export function credentialsGuide() {
  stopGuide()
  startGuide(
    {
      id: 'firstUseSetting',
      title: '未配置服务',
      text: '你应该点击这里去配置一下服务哦~🖊️',
      attachTo: { element: '#setting-wrapper', on: 'left' },
      classes: 'guide_wrapper',
    },
    'firstUseSetting',
  )
}
