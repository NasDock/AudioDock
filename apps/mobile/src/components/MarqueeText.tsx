import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  LayoutChangeEvent,
  StyleProp,
  StyleSheet,
  Text,
  TextStyle,
  View,
} from 'react-native';

interface MarqueeTextProps {
  text: string;
  style?: StyleProp<TextStyle>;
  speed?: number; // Pixels per second
  delay?: number; // Delay before starting animation in ms
}

const MarqueeText: React.FC<MarqueeTextProps> = ({
  text,
  style,
  speed = 40,
  delay = 2000,
}) => {
  const [containerWidth, setContainerWidth] = useState(0);
  const [textWidth, setTextWidth] = useState(0);
  const translateX = useRef(new Animated.Value(0)).current;
  const scrollLoop = useRef<Animated.CompositeAnimation | null>(null);

  const onContainerLayout = (event: LayoutChangeEvent) => {
    setContainerWidth(event.nativeEvent.layout.width);
  };

  const onTextLayout = (event: LayoutChangeEvent) => {
    setTextWidth(event.nativeEvent.layout.width);
  };

  useEffect(() => {
    scrollLoop.current?.stop();
    scrollLoop.current = null;
    translateX.setValue(0);

    if (textWidth > containerWidth && containerWidth > 0) {
      const distance = textWidth + 40; // text width + gap
      const duration = (distance / speed) * 1000;

      scrollLoop.current = Animated.sequence([
        Animated.delay(delay),
        Animated.loop(
          Animated.timing(translateX, {
            toValue: -distance,
            duration,
            easing: Easing.linear,
            useNativeDriver: false,
          }),
        ),
      ]);
      scrollLoop.current.start();
    }
    return () => {
      scrollLoop.current?.stop();
      scrollLoop.current = null;
    };
  }, [textWidth, containerWidth, text, speed, delay, translateX]);

  const animatedStyle = {
    transform: [{ translateX }],
  };

  const shouldScroll = textWidth > containerWidth;

  return (
    <View
      style={styles.container}
      onLayout={onContainerLayout}
    >
      <View style={{ position: 'absolute', opacity: 0 }}>
        <View style={{ flexDirection: 'row' }}>
          <Text style={style} onLayout={onTextLayout}>
            {text}
          </Text>
        </View>
      </View>

      {shouldScroll ? (
        <Animated.View style={[styles.animatedContent, animatedStyle]}>
          <Text style={[style, { marginRight: 40 }]}>
            {text}
          </Text>
          <Text style={style}>
            {text}
          </Text>
        </Animated.View>
      ) : (
        <Text style={style} numberOfLines={1}>
          {text}
        </Text>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    overflow: 'hidden',
    width: '100%',
  },
  animatedContent: {
    flexDirection: 'row',
  },
});

export default MarqueeText;
