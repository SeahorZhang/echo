import { reactive } from 'vue';

const toasts = reactive([]);
let seed = 0;

export function toast(message, duration = 2400) {
  seed += 1;
  const id = seed;
  toasts.push({ id, message });
  setTimeout(() => {
    const index = toasts.findIndex((item) => item.id === id);
    if (index >= 0) {
      toasts.splice(index, 1);
    }
  }, duration);
}

export function useToast() {
  return { toasts, toast };
}
