import { describe, expect, it } from 'vitest';
import { categoryHeaderColor, colorOverrideCss, customThemeCategoryColors } from '../categoryColors';

describe('category colors', () => {
  it('cycles the theme palette by position unless overridden', () => {
    expect(categoryHeaderColor(null, 0)).toBe('var(--color-category-1)');
    expect(categoryHeaderColor(undefined, 5)).toBe('var(--color-category-6)');
    expect(categoryHeaderColor(null, 6)).toBe('var(--color-category-1)');
    expect(categoryHeaderColor('theme-4', 0)).toBe('var(--color-category-4)');
    expect(categoryHeaderColor('#12ab34', 2)).toBe('#12ab34');
    // Anything else (e.g. injected CSS) falls back to automatic.
    expect(categoryHeaderColor('red; background:url(x)', 1)).toBe('var(--color-category-2)');
  });

  it('gives custom themes a readable palette for their sidebar, keeping their own colors', () => {
    const light = customThemeCategoryColors({ 'bg-sidebar': '#f4f0ff', 'category-2': '#aa0055' });
    expect(light['category-1']).toBe('#24318a');
    expect(light['category-2']).toBe('#aa0055');
    const dark = customThemeCategoryColors({ 'bg-sidebar': '#1b1d22' });
    expect(dark['category-1']).toBe('#8fa8ff');
    expect(Object.keys(dark)).toHaveLength(6);
  });

  it('maps channel overrides and leaves unset channels on their normal color', () => {
    expect(colorOverrideCss(null)).toBeNull();
    expect(colorOverrideCss('theme-3')).toBe('var(--color-category-3)');
    expect(colorOverrideCss('#aa3366')).toBe('#aa3366');
    expect(colorOverrideCss('theme-9')).toBeNull();
  });
});
