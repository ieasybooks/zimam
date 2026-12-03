// A number this browser keeps between visits, as how wide a part of the page is.
import { ref } from 'vue'

/** The number kept under `key`, or `fallback` while none is or what is isn't `valid`. */
export function keptNumber(key: string, fallback: number, valid: (value: number) => boolean) {
  function read() {
    try {
      const kept = Number(localStorage.getItem(key) ?? NaN)
      return valid(kept) ? kept : fallback
    } catch {
      return fallback
    }
  }
  const value = ref(read())
  function set(next: number, keep = true) {
    value.value = next
    if (!keep) return
    try {
      localStorage.setItem(key, String(next))
    } catch {
      // Not kept in a private window. The number still holds until the page closes.
    }
  }
  return { value, set }
}
