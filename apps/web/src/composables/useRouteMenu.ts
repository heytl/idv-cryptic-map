import { computed, ref, watch } from "vue";
import type { RouteChoice } from "@idv-map/shared/dynamic";

interface Options {
  choices: readonly RouteChoice[];
  visible: boolean;
  floorIndex: number;
}

export function useRouteMenu(options: Options, selectRoute: (id: string | null) => void,
  contains: (node: EventTarget | null) => boolean, focusTrigger: () => void) {
  const open = ref(false);
  const multiple = computed(() => options.choices.length > 1);

  function close(restoreFocus = false) {
    open.value = false;
    if (restoreFocus) focusTrigger();
  }

  function select(id: string | null) {
    selectRoute(id);
    close(open.value);
  }

  function toggle() {
    if (multiple.value) {
      open.value = !open.value;
    } else {
      const route = options.choices[0];
      if (route) select(options.visible ? null : route.routeId);
    }
  }

  watch(() => options.floorIndex, () => close());
  watch(multiple, value => { if (!value) close(); });
  watch(open, (visible, _before, onCleanup) => {
    if (!visible) return;
    const outside = (event: PointerEvent) => { if (!contains(event.target)) close(); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    const capture = { capture: true };
    document.addEventListener("pointerdown", outside, capture);
    document.addEventListener("keydown", escape, capture);
    onCleanup(() => {
      document.removeEventListener("pointerdown", outside, capture);
      document.removeEventListener("keydown", escape, capture);
    });
  });

  return { open, multiple, toggle, select };
}
