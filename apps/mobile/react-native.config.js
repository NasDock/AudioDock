module.exports = {
  dependencies: {
    "@uiw/react-native-alipay": {
      platforms: {
        android: {},
      },
    },
    "react-native-iap": {
      platforms: {
        android: null,
      },
    },
    "react-native-wechat-lib": {
      platforms: {
        android: {},
      },
    },
    // 仅 iOS 使用 JSC（Podfile 已切 JSC 修复 Hermes GC 闪退）。
    // 该包的 android 模块在 hermesEnabled=true 时会直接 throw GradleException，
    // 而 Android 仍走 Hermes，故关闭其 Android 自动链接，避免 assembleRelease 配置阶段失败。
    "@react-native-community/javascriptcore": {
      platforms: {
        android: null,
      },
    },
  },
};
