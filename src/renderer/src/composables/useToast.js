import { reactive } from 'vue';

const toasts = reactive([]);
let seed = 0;

export function toast(message) {
  seed += 1;
  const id = seed;
  toasts.push({ id, message });
  setTimeout(() => {
    const index = toasts.findIndex((item) => item.id === id);
    if (index >= 0) {
      toasts.splice(index, 1);
    }
  }, 2400);
}

export function useToast() {
  return { toasts, toast };
}
