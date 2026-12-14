import { useEffect, useRef, type ReactNode } from 'react';
import { Animated, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

/** Takes up space in the message layout while a typing indicator fades in or out. */
export function AnimatedTypingBar({ visible, style, children }: {
  visible: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const progress = useRef(new Animated.Value(visible ? 1 : 0)).current;

  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: visible ? 1 : 0,
      duration: 180,
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [progress, visible]);

  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
      style={{ height: progress.interpolate({ inputRange: [0, 1], outputRange: [0, 40] }), opacity: progress, overflow: 'hidden' }}
    >
      <Animated.View style={[styles.content, style]}>{children}</Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  content: { height: 40 },
});
