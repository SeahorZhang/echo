import { defineComponent, h } from 'vue';

/** @iconify/vue 的测试桩：只保留图标名称，不发起网络请求 */
export const Icon = defineComponent({
  name: 'Icon',
  props: {
    icon: { type: String, default: '' },
  },
  setup(props) {
    return () => h('span', { class: 'icon-stub', 'data-icon': props.icon });
  },
});
