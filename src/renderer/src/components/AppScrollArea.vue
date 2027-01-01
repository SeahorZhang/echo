<script setup>
import {
  ScrollAreaCorner,
  ScrollAreaRoot,
  ScrollAreaScrollbar,
  ScrollAreaThumb,
  ScrollAreaViewport,
} from 'reka-ui';

defineProps({
  type: {
    type: String,
    default: 'hover',
  },
  viewportClass: {
    type: String,
    default: '',
  },
});
</script>

<template>
  <ScrollAreaRoot :type="type" class="overflow-hidden">
    <ScrollAreaViewport class="h-full w-full" :class="viewportClass">
      <slot />
    </ScrollAreaViewport>
    <ScrollAreaScrollbar
      orientation="vertical"
      class="flex w-2 touch-none p-0.5 transition-opacity select-none data-[state=hidden]:opacity-0"
    >
      <ScrollAreaThumb
        class="relative flex-1 rounded-full bg-muted/35 transition-colors hover:bg-muted/60"
      />
    </ScrollAreaScrollbar>
    <ScrollAreaCorner />
  </ScrollAreaRoot>
</template>
