/**
 * 当前生效的第三方音乐数据源模式。
 *
 * fnos / zspace 各自有一套独立的会话与适配器，切换时只能有一个生效。
 * 各 API 实现通过 `isFnosSource()` / `isZspaceSource()` 判断要不要转调适配器；
 * 能力差异（MV、有声书、播放事件等）通过 `getSourceMode()` 统一判定。
 */
export type SourceMode = 'audiodock' | 'fnos' | 'zspace';

let currentMode: SourceMode = 'audiodock';

export function getSourceMode(): SourceMode {
  return currentMode;
}

export function setSourceMode(mode: SourceMode): void {
  currentMode = mode;
}

/** 是否处于第三方音乐源（飞牛 / 极空间） */
export function isThirdPartySource(): boolean {
  return currentMode !== 'audiodock';
}
