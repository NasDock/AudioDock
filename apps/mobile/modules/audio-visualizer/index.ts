import { Platform } from "react-native";
import { requireNativeModule } from "expo-modules-core";

// iOS 无实现（AVPlayer 无法 tap PCM，真实频谱下轮走服务端预分析），
// 仅 Android 加载原生模块；其他平台全部 no-op，JS 调用方回退合成节奏。
// try/catch 兜底：旧 dev client 未编译进本模块时 requireNativeModule 会同步 throw。
let Native: any = null;
if (Platform.OS === "android") {
  try {
    Native = requireNativeModule("AudioVisualizer");
  } catch {
    Native = null;
  }
}

/** 启动全局输出混音捕获（幂等）。返回 false = 启动失败（无权限 / 设备不支持） */
export function startVisualizer(): boolean {
  if (!Native) return false;
  try {
    return !!Native.start();
  } catch {
    return false;
  }
}

/**
 * 采样一帧并对数分组为 bands 个频段能量（0..255）。
 * 返回空数组 = 未启动 / 采样失败。
 */
export function sampleBands(bands: number): number[] {
  if (!Native) return [];
  try {
    return (Native.sampleBands(bands) as number[]) ?? [];
  } catch {
    return [];
  }
}

/** 释放 Visualizer（一般不需要调用，App 生命周期内常驻） */
export function stopVisualizer(): void {
  if (!Native) return;
  try {
    Native.stop();
  } catch {
    // no-op
  }
}
