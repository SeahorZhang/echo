<script setup>
import { ref } from 'vue';
import { AnimatePresence, motion } from 'motion-v';
import { TooltipProvider } from 'reka-ui';
import AppSidebar from './components/AppSidebar.vue';
import CastView from './components/CastView.vue';
import RecentView from './components/RecentView.vue';
import SettingsView from './components/SettingsView.vue';
import AddDeviceModal from './components/AddDeviceModal.vue';
import PairRequestModal from './components/PairRequestModal.vue';
import ToastHost from './components/ToastHost.vue';

const view = ref('devices');
const modalOpen = ref(false);
</script>

<template>
  <TooltipProvider :delay-duration="200">
    <div class="flex h-full">
      <AppSidebar :view="view" @update:view="view = $event" @add="modalOpen = true" />

      <div class="flex min-w-0 flex-1 flex-col">
        <main class="min-h-0 flex-1 overflow-hidden px-6 py-5">
          <AnimatePresence mode="wait" :initial="false">
            <motion.div
              :key="view"
              class="h-full"
              :initial="{ opacity: 0, y: 10 }"
              :animate="{ opacity: 1, y: 0 }"
              :exit="{ opacity: 0, y: -8 }"
              :transition="{ duration: 0.18, ease: 'easeOut' }"
            >
              <CastView v-if="view === 'devices'" @add="modalOpen = true" />
              <RecentView v-else-if="view === 'recent'" @open-devices="view = 'devices'" />
              <SettingsView v-else />
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      <AddDeviceModal :open="modalOpen" @close="modalOpen = false" />
      <PairRequestModal />
      <ToastHost />
    </div>
  </TooltipProvider>
</template>
