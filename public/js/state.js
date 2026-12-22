// App-wide state: the signed-in user and the cart. Prices are never stored here;
// the cart only keeps product ids, and prices always come from the server.

import { api } from "./api.js";

const CART_KEY = "vortex.cart.v1";

export const state = {
  user: null,
  ready: false,
};

const listeners = new Set();
export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function emit() {
  for (const fn of listeners) fn(state);
}

export async function loadUser() {
  try {
    const data = await api("/api/me");
    state.user = data.user;
  } catch (_err) {
    state.user = null;
  }
  state.ready = true;
  emit();
  return state.user;
}

export function setUser(user) {
  state.user = user;
  emit();
}

export function isOwner() {
  return Boolean(state.user && state.user.role === "owner");
}

// ---- cart ----

function readCart() {
  try {
    const raw = localStorage.getItem(CART_KEY);
    const ids = raw ? JSON.parse(raw) : [];
    return Array.isArray(ids) ? ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  } catch (_err) {
    return [];
  }
}

function writeCart(ids) {
  try {
    localStorage.setItem(CART_KEY, JSON.stringify([...new Set(ids)]));
  } catch (_err) {
    // Storage can be blocked in private mode; the cart then lasts for this page only.
  }
  emit();
}

export const cart = {
  ids() {
    return readCart();
  },
  has(id) {
    return readCart().includes(Number(id));
  },
  add(id) {
    writeCart([...readCart(), Number(id)]);
  },
  remove(id) {
    writeCart(readCart().filter((x) => x !== Number(id)));
  },
  replace(ids) {
    writeCart(ids);
  },
  clear() {
    writeCart([]);
  },
  count() {
    return readCart().length;
  },
};
