const assert = require("node:assert/strict");

module.exports = async function assertMapControls(page, buttonSize, iconSize, routeVisible) {
  const controls = await page.locator(".map-floating-controls .tool-btn:visible").evaluateAll(async buttons => {
    await Promise.all(buttons.map(button =>
      Promise.all(button.getAnimations().map(animation => animation.finished.catch(() => {})))));
    return buttons.map(button => {
      const svg = button.querySelector("svg");
      const bounds = button.getBoundingClientRect();
      const icon = svg.getBoundingClientRect();
      const drawing = svg.getBBox();
      const style = getComputedStyle(button);
      return {
        tool: button.classList[1],
        button: [bounds.width, bounds.height],
        icon: [icon.width, icon.height],
        centerX: bounds.x + bounds.width / 2,
        iconOffset: [icon.x + icon.width / 2 - bounds.x - bounds.width / 2,
          icon.y + icon.height / 2 - bounds.y - bounds.height / 2],
        boxSizing: style.boxSizing,
        border: [style.borderTop, style.borderRight, style.borderBottom, style.borderLeft],
        appearance: {
          borderColor: style.borderColor,
          borderStyle: style.borderStyle,
          borderWidth: style.borderWidth,
          backgroundColor: style.backgroundColor,
          color: style.color,
          opacity: style.opacity,
          boxShadow: style.boxShadow,
        },
        routeActive: button.classList.contains("route-btn") && button.classList.contains("active"),
        viewBox: svg.getAttribute("viewBox"),
        strokeWidth: getComputedStyle(svg).strokeWidth,
        drawing: [drawing.x, drawing.y, drawing.width, drawing.height],
      };
    });
  });
  const context = JSON.stringify(controls);
  assert.deepEqual(controls.map(c => c.tool), ["fullscreen-btn", "route-btn", "rotate-btn", "reset-btn"], context);
  const first = controls[0];
  for (const control of controls) {
    const activeRoute = control.tool === "route-btn" && routeVisible;
    assert.equal(control.routeActive, activeRoute, context);
    if (activeRoute) {
      assert.equal(control.appearance.backgroundColor, first.appearance.color, context);
      assert.notEqual(control.appearance.backgroundColor, first.appearance.backgroundColor, context);
    } else {
      assert.deepEqual(control.appearance, first.appearance, `${control.tool} 常态样式应一致`);
    }
    assert.deepEqual(control.button, [buttonSize, buttonSize], context);
    assert.deepEqual(control.icon, [iconSize, iconSize], context);
    assert.deepEqual(control.iconOffset, [0, 0], context);
    assert.equal(control.centerX, first.centerX, context);
    assert.equal(control.boxSizing, "border-box", context);
    assert.deepEqual(control.border, first.border, context);
    assert.equal(control.viewBox, "0 0 24 24", context);
    assert.equal(control.strokeWidth, "2px", context);
    assert.deepEqual(control.drawing.map(n => Number(n.toFixed(3))), [3, 3, 18, 18], context);
  }
  return controls;
};
