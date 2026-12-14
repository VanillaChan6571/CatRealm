import { Dimensions, type View } from 'react-native';

/** A FlatList row can be viewable while its attachment is still offscreen. */
export function observeViewInWindow(view: () => View | null, onVisibility: (visible: boolean) => void): () => void {
  let active = true;
  const measure = () => {
    view()?.measureInWindow((x, y, width, height) => {
      if (!active) return;
      const viewport = Dimensions.get('window');
      onVisibility(width > 0 && height > 0 && x < viewport.width && x + width > 0 && y < viewport.height && y + height > 0);
    });
  };
  measure();
  const interval = setInterval(measure, 300);
  return () => { active = false; clearInterval(interval); };
}
