import type { Category } from '@clairflux/shared';

/**
 * Resolves a root category name plus its direct subcategory names for transaction drill-down navigation.
 */
export function resolveCategorySubtreeNames(
  categoryId: string,
  fallbackName: string,
  categories: readonly Category[],
): readonly string[] {
  const target = categories.find((cat) => cat.id === categoryId);
  const names = new Set<string>();
  if (target !== undefined) {
    names.add(target.name);
    for (const child of categories) {
      if (child.parent_id === target.id) {
        names.add(child.name);
      }
    }
  }
  if (names.size === 0 && fallbackName.trim().length > 0) {
    names.add(fallbackName.trim());
  }
  return [...names];
}
