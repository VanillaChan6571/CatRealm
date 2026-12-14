import { beforeEach, describe, expect, it } from 'vitest';
import { useSidebarLayoutStore } from '../sidebarLayoutStore';

describe('sidebar layout store', () => {
  beforeEach(() => {
    useSidebarLayoutStore.setState({ collapsedCategories: {}, categoryPins: {}, pinOptions: null });
  });

  it('folds categories per realm', () => {
    const store = useSidebarLayoutStore.getState();
    store.toggleCollapsed('https://a.test', 'cat-1');
    expect(useSidebarLayoutStore.getState().isCollapsed('https://a.test', 'cat-1')).toBe(true);
    expect(useSidebarLayoutStore.getState().isCollapsed('https://b.test', 'cat-1')).toBe(false);
    useSidebarLayoutStore.getState().toggleCollapsed('https://a.test', 'cat-1');
    expect(useSidebarLayoutStore.getState().isCollapsed('https://a.test', 'cat-1')).toBe(false);
  });

  it('pins and unpins channels to their category', () => {
    const store = useSidebarLayoutStore.getState();
    store.setCategoryPinned('https://a.test', 'ch-1', true);
    expect(useSidebarLayoutStore.getState().isCategoryPinned('https://a.test', 'ch-1')).toBe(true);
    const before = useSidebarLayoutStore.getState().categoryPins;
    useSidebarLayoutStore.getState().setCategoryPinned('https://a.test', 'ch-1', true);
    expect(useSidebarLayoutStore.getState().categoryPins).toBe(before); // no-op
    useSidebarLayoutStore.getState().setCategoryPinned('https://a.test', 'ch-1', false);
    expect(useSidebarLayoutStore.getState().categoryPins).toEqual({});
  });
});
