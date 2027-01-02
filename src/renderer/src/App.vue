<script setup>
import { onMounted, onUnmounted, ref } from 'vue';
import { AnimatePresence, motion } from 'motion-v';
import { TooltipProvider } from 'reka-ui';
import AppSidebar from './components/AppSidebar.vue';
import CastView from './components/CastView.vue';
import AppManageView from './components/AppManageView.vue';
import RecentView from './components/RecentView.vue';
import SettingsView from './components/SettingsView.vue';
import AddDeviceModal from './components/AddDeviceModal.vue';
import PairRequestModal from './components/PairRequestModal.vue';
import WirelessDebuggingGuide from './components/WirelessDebuggingGuide.vue';
import AboutWindow from './components/AboutWindow.vue';
import ToastHost from './components/ToastHost.vue';
import { toast } from './composables/useToast';

const isAboutWindow = new URLSearchParams(window.location.search).get('window') === 'about';
const view = ref('devices');
const modalOpen = ref(false);
const appVersion = ref('');
let unsubscribeOpenSettings = null;
let unsubscribeToast = null;

onMounted(async () => {
  if (!isAboutWindow) {
    unsubscribeOpenSettings = window.echo?.app?.onOpenSettings?.(() => {
      view.value = 'settings';
    });
    unsubscribeToast = window.echo?.app?.onToast?.((message) => {
      if (message) {
        toast(message, 5000);
      }
    });
  }
  try {
    appVersion.value = (await window.echo?.app?.getVersion()) ?? '';
  } catch {
    appVersion.value = '';
  }
});

onUnmounted(() => {
  unsubscribeOpenSettings?.();
  unsubscribeToast?.();
});
</script>

<template>
  <AboutWindow v-if="isAboutWindow" :version="appVersion" />
  <TooltipProvider v-else :delay-duration="200">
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
              <AppManageView v-else-if="view === 'apps'" @add="modalOpen = true" />
              <RecentView v-else-if="view === 'recent'" @open-devices="view = 'devices'" />
              <SettingsView v-else :app-version="appVersion" />
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      <AddDeviceModal :open="modalOpen" @close="modalOpen = false" />
      <PairRequestModal />
      <WirelessDebuggingGuide />
      <ToastHost />
    </div>
  </TooltipProvider>
</template>
