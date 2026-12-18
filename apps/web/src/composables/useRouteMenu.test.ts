import { effectScope, nextTick, reactive } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRouteMenu } from "./useRouteMenu";

const first = { routeId: "a", name: "路线 A" };
const second = { routeId: "b", name: "路线 B" };
let documentEvents: EventTarget;
let scope: ReturnType<typeof effectScope>;

beforeEach(() => {
  scope = effectScope();
  documentEvents = new EventTarget();
  vi.stubGlobal("document", documentEvents);
});
afterEach(() => { scope.stop(); vi.unstubAllGlobals(); });

function setup(choices = [first, second]) {
  const props = reactive({ choices, visible: true, floorIndex: 0 });
  const selection = vi.fn();
  const focus = vi.fn();
  const contains = vi.fn(() => false);
  return { ...scope.run(() => useRouteMenu(props, selection, contains, focus))!, props, selection, focus, contains };
}

it.each([first, { routeId: "legacy", name: "默认路线" }])("单条路线直接切换，没有菜单", choice => {
  const menu = setup([choice]);
  menu.toggle();
  expect(menu.selection).toHaveBeenLastCalledWith(null);
  menu.props.visible = false;
  menu.toggle();
  expect(menu.selection).toHaveBeenLastCalledWith(choice.routeId);
  expect(menu.open.value).toBe(false);
});

it("选项、Esc、楼层变化、外部点击都收起菜单", async () => {
  const menu = setup();
  const reopen = async () => { menu.toggle(); await nextTick(); expect(menu.open.value).toBe(true); };
  await reopen();
  menu.select(second.routeId);
  expect(menu.selection).toHaveBeenLastCalledWith(second.routeId);
  expect(menu.open.value).toBe(false);
  await nextTick();
  await reopen();
  const escape = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
  documentEvents.dispatchEvent(escape);
  expect(escape.defaultPrevented).toBe(true);
  expect(menu.focus).toHaveBeenCalled();
  expect(menu.open.value).toBe(false);
  await nextTick();
  await reopen();
  menu.props.floorIndex++;
  await nextTick();
  expect(menu.open.value).toBe(false);
  await reopen();
  menu.contains.mockReturnValueOnce(true);
  documentEvents.dispatchEvent(new Event("pointerdown"));
  expect(menu.open.value).toBe(true);
  documentEvents.dispatchEvent(new Event("pointerdown"));
  expect(menu.open.value).toBe(false);
});
