/**
 * 播放器皮肤设置弹窗（对齐 desktop Player/SkinSettings）：
 * - 播放器样式：3×2 卡片网格，每张卡片用**当前封面**实时渲染该样式；
 * - 歌词：当前行预览 + 对齐三段（左/中/右）+ 字号滑条；
 * - 底部：恢复默认 / 完成，设置即时生效并本地保存；
 * - 动感光晕仅会员可用（非会员展示皇冠标签，点击应用拦截提示）。
 *
 * 手机竖屏为底部半屏弹层，横屏/平板为居中弹窗（内容超出可滚动）。
 * 卡片缩略图恒静止（isPlaying=false），只有当前播放中的样式预览带播放状态。
 */
import { usePlayer } from "@/src/context/PlayerContext";
import { useTheme } from "@/src/context/ThemeContext";
import { useLocalVipStatus } from "@/src/hooks/usePlayerTheme";
import { useCoverVisual } from "@/src/hooks/useCoverDominantColor";
import { trackEvent } from "@/src/services/tracking";
import {
  PLAYER_SKIN_DEFAULTS,
  usePlayerSkin,
  type CoverStyle,
  type LyricsAlign,
} from "@/src/store/playerSkin";
import { getImageSource, getImageUrl } from "@/src/utils/image";
import { getMediaHeaders } from "@/src/utils/mediaAuth";
import { StyledCover } from "@/src/components/CoverStyles";
import VinylCover from "@/src/components/VinylCover";
import ProgressiveImage from "@/src/components/ProgressiveImage";
import { Ionicons } from "@expo/vector-icons";
import { Slider } from "@miblanchard/react-native-slider";
import { TrackingEvent as TE, TrackingFeature as TF } from "@soundx/services";
import React, { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Track } from "@/src/models";

const STYLE_OPTIONS: { value: CoverStyle; labelKey: string }[] = [
  { value: "square", labelKey: "player.styleDefault" },
  { value: "vinyl", labelKey: "player.styleVinyl" },
  { value: "cd", labelKey: "player.styleCd" },
  { value: "cassette", labelKey: "player.styleCassette" },
  { value: "polaroid", labelKey: "player.stylePolaroid" },
  { value: "ambient", labelKey: "player.styleAmbient" },
];

const ALIGN_OPTIONS: { value: LyricsAlign; labelKey: string }[] = [
  { value: "left", labelKey: "player.alignLeft" },
  { value: "center", labelKey: "player.alignCenter" },
  { value: "right", labelKey: "player.alignRight" },
];

/** 歌词预览按 0.72 缩放（与 desktop 预览一致） */
const PREVIEW_LYRICS_SCALE = 0.72;

interface PlayerSkinModalProps {
  visible: boolean;
  onClose: () => void;
  currentTrack: Track | null;
}

/** 解析 LRC（与桌面端一致的当前行定位只需要 time/text） */
const parseLines = (raw?: string | null): { time: number; text: string }[] => {
  if (!raw) return [];
  const lines: { time: number; text: string }[] = [];
  for (const line of raw.split("\n")) {
    const m = line.match(/\[(\d+):(\d+)(?:\.(\d+))?\](.*)/);
    if (m) {
      const ms = m[3] ? parseInt(m[3], 10) : 0;
      const time = parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + ms / 1000;
      const text = m[4].trim();
      if (text) lines.push({ time, text });
    } else if (line.trim() && !line.startsWith("[")) {
      lines.push({ time: 0, text: line.trim() });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
};

const PlayerSkinModalContent: React.FC<PlayerSkinModalProps> = ({
  visible,
  onClose,
  currentTrack,
}) => {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const isLandscape = windowWidth > windowHeight;

  const { position, isPlaying } = usePlayer();
  const {
    coverStyle,
    lyricsAlign,
    lyricsFontSize,
    setCoverStyle,
    setLyricsAlign,
    setLyricsFontSize,
  } = usePlayerSkin();
  const isVip = useLocalVipStatus();
  // 会员过期后的本地残留 ambient 按方形展示与选中
  const selectedStyle: CoverStyle =
    coverStyle === "ambient" && !isVip ? "square" : coverStyle;
  const canUseStyle = (value: CoverStyle) => value !== "ambient" || isVip;

  // 当前封面：主题色 + 高清/低档 URL
  const { color: accentColor } = useCoverVisual(currentTrack?.cover);
  const headers = useMemo(() => {
    const h = getMediaHeaders();
    return Object.keys(h).length > 0 ? h : undefined;
  }, [currentTrack?.cover]);
  const lyrics = useMemo(() => parseLines(currentTrack?.lyrics), [currentTrack?.lyrics]);
  /** 当前歌词行：定位规则与播放页一致 */
  const currentLine = useMemo(() => {
    if (lyrics.length === 0) return null;
    let index = lyrics.findIndex((line) => line.time > position) - 1;
    if (index === -2) index = -1;
    else if (index === -1) index = lyrics.length - 1;
    return index >= 0 ? lyrics[index].text : "";
  }, [lyrics, position]);

  const applyStyle = (value: CoverStyle) => {
    if (!canUseStyle(value)) {
      // 非会员点击 ambient：拦截并提示（对齐 desktop）
      Alert.alert(t("settings.playerThemeVipBadge"), t("settings.playerThemeVipOnly"));
      return;
    }
    trackEvent({
      feature: TF.THEME,
      eventName: TE.THEME_SKIN_CHANGE,
      metadata: { setting: "coverStyle", value },
    });
    setCoverStyle(value);
  };

  const handleReset = () => {
    setCoverStyle(PLAYER_SKIN_DEFAULTS.coverStyle);
    setLyricsAlign(PLAYER_SKIN_DEFAULTS.lyricsAlign);
    setLyricsFontSize(PLAYER_SKIN_DEFAULTS.lyricsFontSize);
  };

  const previewFontSize = Math.round(lyricsFontSize * PREVIEW_LYRICS_SCALE * 10) / 10;

  const renderThumb = (style: CoverStyle, isCurrent: boolean) => {
    if (!currentTrack) return null;
    const artUri = getImageUrl(currentTrack.cover, "https://picsum.photos/400", 300);
    const artPlaceholder = getImageUrl(currentTrack.cover, "https://picsum.photos/400", 96);
    // 只有当前选中的样式在播放时带动效，其余卡片静止
    const playing = isCurrent && isPlaying;
    if (style === "square") {
      return (
        <ProgressiveImage
          source={getImageSource(currentTrack.cover, "https://picsum.photos/400", 300)}
          placeholderSource={getImageSource(currentTrack.cover, "https://picsum.photos/400", 96)}
          style={{ width: 64, height: 64, borderRadius: 4 }}
        />
      );
    }
    if (style === "vinyl") {
      return (
        <VinylCover
          uri={artUri}
          placeholderUri={artPlaceholder}
          headers={headers}
          size={64}
          isPlaying={playing}
          tonearm={false}
        />
      );
    }
    return (
      <StyledCover
        style={style}
        uri={artUri}
        placeholderUri={artPlaceholder}
        headers={headers}
        size={style === "cassette" ? 68 : style === "polaroid" ? 60 : 64}
        isPlaying={playing}
        title={currentTrack.name}
        artist={currentTrack.artist}
        accentColor={accentColor}
      />
    );
  };

  const body = (
    <ScrollView
      style={{ flexShrink: 1 }}
      contentContainerStyle={{ paddingBottom: 12 }}
      showsVerticalScrollIndicator={false}
    >
      {/* 播放器样式 */}
      <View style={styles.secHead}>
        <Text style={[styles.secTitle, { color: colors.secondary }]}>
          {t("player.playerStyle")}
        </Text>
        <Text style={[styles.secHint, { color: colors.secondary }]}>
          {t("player.skinCoverHint", { count: STYLE_OPTIONS.length })}
        </Text>
      </View>
      <View style={styles.grid}>
        {STYLE_OPTIONS.map((option) => {
          const vipOnly = option.value === "ambient";
          const isCurrent = option.value === selectedStyle;
          return (
            <TouchableOpacity
              key={option.value}
              activeOpacity={0.8}
              style={[
                styles.card,
                {
                  backgroundColor: isCurrent
                    ? "rgba(150,150,150,0.14)"
                    : "rgba(150,150,150,0.07)",
                  borderColor: isCurrent ? colors.primary : "transparent",
                },
              ]}
              onPress={() => applyStyle(option.value)}
            >
              <View style={styles.thumb}>{renderThumb(option.value, option.value === coverStyle)}</View>
              <Text
                style={[
                  styles.cardName,
                  { color: isCurrent ? colors.text : colors.secondary, fontWeight: isCurrent ? "600" : "400" },
                ]}
                numberOfLines={1}
              >
                {t(option.labelKey)}
              </Text>
              {vipOnly && (
                <View style={styles.vipTag}>
                  <Ionicons name="star" size={9} color="#4a2d00" />
                  <Text style={styles.vipTagText}>{t("settings.playerThemeVipBadge")}</Text>
                </View>
              )}
              {isCurrent && (
                <View style={[styles.badge, { backgroundColor: colors.primary }]}>
                  <Ionicons name="checkmark" size={11} color="#fff" />
                </View>
              )}
            </TouchableOpacity>
          );
        })}
      </View>

      {/* 歌词：当前行预览 + 对齐 / 字号 */}
      <View style={styles.secHead}>
        <Text style={[styles.secTitle, { color: colors.secondary }]}>
          {t("player.skinLyrics")}
        </Text>
        <Text style={[styles.secHint, { color: colors.secondary }]}>
          {t("player.skinLyricsPreview")}
        </Text>
      </View>
      <View style={styles.lyricPv}>
        {currentLine === null ? (
          <Text style={[styles.lyricOk, { color: colors.secondary }]}>
            {t("player.skinNoLyrics")}
          </Text>
        ) : (
          <Text
            style={[
              styles.lyricOk,
              {
                color: currentLine ? colors.text : colors.secondary,
                fontSize: previewFontSize,
                textAlign: lyricsAlign,
                fontWeight: currentLine ? "600" : "400",
              },
            ]}
            numberOfLines={2}
          >
            {currentLine || "…"}
          </Text>
        )}
      </View>

      <View style={styles.row}>
        <Text style={[styles.rowLabel, { color: colors.secondary }]}>
          {t("player.skinAlign")}
        </Text>
        <View style={styles.seg}>
          {ALIGN_OPTIONS.map((option) => {
            const active = option.value === lyricsAlign;
            return (
              <TouchableOpacity
                key={option.value}
                style={[
                  styles.segBtn,
                  active && { backgroundColor: colors.primary },
                ]}
                onPress={() => {
                  trackEvent({
                    feature: TF.THEME,
                    eventName: TE.THEME_SKIN_CHANGE,
                    metadata: { setting: "lyricsAlign", value: option.value },
                  });
                  setLyricsAlign(option.value);
                }}
              >
                <Text
                  style={{
                    color: active ? "#fff" : colors.secondary,
                    fontSize: 12,
                    fontWeight: "600",
                  }}
                >
                  {t(option.labelKey)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      <View style={styles.row}>
        <Text style={[styles.rowLabel, { color: colors.secondary }]}>
          {t("player.skinFontSize")}
        </Text>
        <View style={styles.sliderWrap}>
          <Slider
            containerStyle={{ flex: 1, height: 32 }}
            minimumValue={12}
            maximumValue={28}
            step={1}
            value={lyricsFontSize}
            onValueChange={(v) => setLyricsFontSize(Math.round(Array.isArray(v) ? v[0] : v))}
            onSlidingComplete={(v) => {
              trackEvent({
                feature: TF.THEME,
                eventName: TE.THEME_SKIN_CHANGE,
                metadata: { setting: "lyricsFontSize", value: Math.round(Array.isArray(v) ? v[0] : v) },
              });
            }}
            minimumTrackTintColor={colors.primary}
            maximumTrackTintColor={colors.border}
            thumbTintColor={colors.primary}
          />
          <Text style={[styles.sliderValue, { color: colors.secondary }]}>
            {lyricsFontSize}px
          </Text>
        </View>
      </View>
    </ScrollView>
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      supportedOrientations={["portrait", "landscape", "landscape-left", "landscape-right"]}
    >
      <Pressable style={styles.backdrop} onPress={onClose}>
        <View
          style={[
            styles.sheet,
            isLandscape && styles.centeredSheet,
            {
              backgroundColor: colors.card,
              paddingBottom: isLandscape ? 16 : insets.bottom + 16,
              maxHeight: isLandscape ? windowHeight - 60 : windowHeight * 0.86,
            },
          ]}
        >
          <Pressable onPress={() => {}}>
            {/* 头部 */}
            <View style={styles.header}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.headTitle, { color: colors.text }]}>
                  {t("player.playerStyle")}
                </Text>
                <Text style={[styles.headSub, { color: colors.secondary }]}>
                  {t("player.skinApplyHint")}
                </Text>
              </View>
              <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
                <Ionicons name="close" size={22} color={colors.text} />
              </TouchableOpacity>
            </View>
            {body}
            {/* 底部操作 */}
            <View style={[styles.foot, { borderTopColor: colors.border }]}>
              <Text style={[styles.footNote, { color: colors.secondary }]} numberOfLines={1}>
                {t("player.skinSavedHint")}
              </Text>
              <View style={styles.footBtns}>
                <TouchableOpacity
                  onPress={handleReset}
                  style={[styles.btn, { borderColor: colors.border }]}
                >
                  <Text style={[styles.btnText, { color: colors.text }]}>
                    {t("player.skinReset")}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={onClose}
                  style={[styles.btn, styles.btnPrimary, { backgroundColor: colors.primary }]}
                >
                  <Text style={[styles.btnText, { color: "#fff", fontWeight: "600" }]}>
                    {t("player.skinDone")}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </Pressable>
        </View>
      </Pressable>
    </Modal>
  );
};

export const PlayerSkinModal: React.FC<PlayerSkinModalProps> = (props) => {
  const [contentMounted, setContentMounted] = useState(props.visible);

  useEffect(() => {
    if (props.visible) {
      setContentMounted(true);
      return;
    }
    if (!contentMounted) return;

    // 给关闭动画留出时间，随后卸载预览、进度订阅和可能运行的光晕动画。
    const timer = setTimeout(() => setContentMounted(false), 300);
    return () => clearTimeout(timer);
  }, [props.visible, contentMounted]);

  if (!contentMounted && !props.visible) return null;

  return <PlayerSkinModalContent {...props} />;
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
    alignItems: "center",
  },
  sheet: {
    width: "100%",
    maxWidth: 520,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 20,
    paddingTop: 16,
  },
  centeredSheet: {
    borderRadius: 22,
    paddingTop: 16,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingBottom: 10,
  },
  headTitle: {
    fontSize: 17,
    fontWeight: "600",
  },
  headSub: {
    marginTop: 3,
    fontSize: 12,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  secHead: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    marginTop: 14,
    marginBottom: 8,
  },
  secTitle: {
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.4,
  },
  secHint: {
    fontSize: 11,
    flexShrink: 1,
    textAlign: "right",
    marginLeft: 8,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  card: {
    width: "31%",
    paddingVertical: 12,
    paddingHorizontal: 4,
    borderRadius: 14,
    borderWidth: 1.5,
    alignItems: "center",
  },
  thumb: {
    height: 70,
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  cardName: {
    fontSize: 12,
    marginTop: 6,
  },
  vipTag: {
    position: "absolute",
    top: 6,
    right: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    height: 16,
    paddingHorizontal: 5,
    borderRadius: 9,
    backgroundColor: "#f6b93b",
  },
  vipTagText: {
    fontSize: 9,
    fontWeight: "700",
    color: "#4a2d00",
  },
  badge: {
    position: "absolute",
    top: 6,
    left: 6,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  lyricPv: {
    minHeight: 46,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: "rgba(150,150,150,0.08)",
    justifyContent: "center",
  },
  lyricOk: {
    lineHeight: 22,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 12,
    gap: 12,
  },
  rowLabel: {
    width: 36,
    fontSize: 13,
  },
  seg: {
    flexDirection: "row",
    gap: 2,
    padding: 3,
    borderRadius: 11,
    backgroundColor: "rgba(150,150,150,0.1)",
  },
  segBtn: {
    height: 30,
    minWidth: 52,
    paddingHorizontal: 10,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  sliderWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
  },
  sliderValue: {
    width: 38,
    textAlign: "right",
    fontSize: 12,
  },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 12,
    marginTop: 12,
    borderTopWidth: 1,
    gap: 10,
  },
  footNote: {
    flex: 1,
    fontSize: 11,
  },
  footBtns: {
    flexDirection: "row",
    gap: 8,
  },
  btn: {
    height: 34,
    paddingHorizontal: 16,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  btnPrimary: {
    borderWidth: 0,
  },
  btnText: {
    fontSize: 13,
  },
});
