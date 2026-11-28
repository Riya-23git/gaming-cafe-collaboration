import { useEffect, useState } from 'react';

/**
 * Food picked on the menu before booking: { menuItemId: quantity }, kept in localStorage so it survives the trip
 * through /book. Checkout pre-fills its food list from it, keeps it in sync, and clears it once the slot is held.
 */
const KEY = 'gcs_food_cart';
const EVENT = 'gcs-food-cart';
export type FoodCart = Record<string, number>;

export function readCart(): FoodCart {
  if (typeof window === 'undefined') return {};
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as unknown;
    if (!v || typeof v !== 'object') return {};
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, q]) => typeof q === 'number' && q > 0).map(([k, q]) => [k, Math.min(20, Math.floor(q as number))]));
  } catch {
    return {};
  }
}

export function writeCart(cart: FoodCart) {
  if (typeof window === 'undefined') return;
  const clean = Object.fromEntries(Object.entries(cart).filter(([, q]) => q > 0));
  try {
    if (Object.keys(clean).length) window.localStorage.setItem(KEY, JSON.stringify(clean));
    else window.localStorage.removeItem(KEY);
  } catch {
    /* storage full or blocked: the cart just won't persist */
  }
  window.dispatchEvent(new Event(EVENT));
}

export const clearCart = () => writeCart({});

/** Live cart for a component (updates when another part of the page changes it). Empty on the server. */
export function useFoodCart(): [FoodCart, (id: string, qty: number) => void] {
  const [cart, setCart] = useState<FoodCart>({});
  useEffect(() => {
    const sync = () => setCart(readCart());
    sync();
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const setQty = (id: string, qty: number) => writeCart({ ...readCart(), [id]: Math.max(0, Math.min(20, qty)) });
  return [cart, setQty];
}
