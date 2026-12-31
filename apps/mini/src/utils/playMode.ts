import Taro from '@tarojs/taro';
import { useState, useEffect, useCallback } from 'react';

export type PlayMode = 'MUSIC' | 'AUDIOBOOK';

const CONTENT_MODE_KEY = 'contentMode';

export const usePlayMode = () => {
  const [mode, setModeState] = useState<PlayMode>('MUSIC');
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    loadMode();
  }, []);

  const loadMode = () => {
    try {
      // Audiobookshelf 全部是有声书，强制 AUDIOBOOK，否则书单会按 MUSIC 过滤成空
      const sourceType = Taro.getStorageSync('currentSourceType');
      if (sourceType === 'Audiobookshelf') {
        setModeState('AUDIOBOOK');
        return;
      }
      // 极空间只有音乐库，强制 MUSIC
      if (sourceType === 'ZSpace') {
        setModeState('MUSIC');
        return;
      }
      const saved = Taro.getStorageSync(CONTENT_MODE_KEY);
      if (saved === 'MUSIC' || saved === 'AUDIOBOOK') {
        setModeState(saved);
      }
    } catch (error) {
      console.error('Failed to load play mode:', error);
    } finally {
      setIsLoaded(true);
    }
  };

  const setMode = useCallback(async (newMode: PlayMode) => {
    const sourceType = Taro.getStorageSync('currentSourceType');
    const effectiveMode = sourceType === 'ZSpace' ? 'MUSIC' : newMode;
    setModeState(effectiveMode);
    try {
      Taro.setStorageSync(CONTENT_MODE_KEY, effectiveMode);
    } catch (error) {
      console.error('Failed to save play mode:', error);
    }
  }, []);

  return {
    mode,
    setMode,
    isLoaded,
  };
};
