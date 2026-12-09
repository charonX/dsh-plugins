export type CompatSaveResult =
  | { readonly kind: 'saved' }
  | { readonly kind: 'cleared' }
  | { readonly kind: 'refused'; readonly message: string }

export type PresetApplyResult =
  | { readonly kind: 'written' }
  | { readonly kind: 'exists' }
  | { readonly kind: 'readonly' }
  | { readonly kind: 'refused'; readonly message: string }
