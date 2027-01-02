import { defineComponent, h } from 'vue';

/** motion-v 的测试桩：渲染普通元素并丢弃动画属性，避免 happy-dom 缺少 Web Animations API */
function passthrough(tag) {
  return defineComponent({
    name: `MotionStub${tag}`,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => {
        const {
          initial: _initial,
          animate: _animate,
          transition: _transition,
          exit: _exit,
          ...rest
        } = attrs;
        return h(tag, rest, slots.default?.());
      };
    },
  });
}

export const motion = {
  span: passthrough('span'),
  button: passthrough('button'),
  div: passthrough('div'),
};

export const AnimatePresence = defineComponent({
  name: 'AnimatePresenceStub',
  props: ['onExitComplete'],
  setup(_props, { slots }) {
    return () => slots.default?.();
  },
});
