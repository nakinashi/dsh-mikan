import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFloatPanelPlacement, FLOAT_ICON_SIZE, FLOAT_PANEL_PAD, FLOAT_BUBBLE_W, FLOAT_BUBBLE_H, FLOAT_PANEL_GAP,
} from '../desktop/float-geometry.js';

const icon = (x, y) => ({ x, y, width: FLOAT_ICON_SIZE, height: FLOAT_ICON_SIZE });

test('float 定位：右下角图标 → 气泡在左，尾巴在右侧且指向图标中心', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  const p = computeFloatPanelPlacement({ icon: icon(1832, 880), workArea: wa });
  assert.equal(p.side, 'right');
  assert.equal(p.width, FLOAT_BUBBLE_W + FLOAT_PANEL_PAD * 2);
  assert.equal(p.height, FLOAT_BUBBLE_H + FLOAT_PANEL_PAD * 2);
  // 气泡右边 = panel.x + pad + bubbleW，应紧挨图标左侧留 gap
  assert.ok(p.x + FLOAT_PANEL_PAD + FLOAT_BUBBLE_W <= 1832 - FLOAT_PANEL_GAP);
  assert.ok(p.y + FLOAT_PANEL_PAD >= wa.y + 4 && p.y + FLOAT_PANEL_PAD + FLOAT_BUBBLE_H <= wa.y + wa.height - 4);
  const iconCy = 880 + FLOAT_ICON_SIZE / 2;
  assert.equal(p.tail, Math.round(iconCy - (p.y + FLOAT_PANEL_PAD)));
  assert.ok(p.tail >= 26 && p.tail <= FLOAT_BUBBLE_H - 26);
});

test('float 定位：左上角图标 → 气泡在右（尾巴在左），被顶到工作区内', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  const p = computeFloatPanelPlacement({ icon: icon(10, 10), workArea: wa });
  assert.equal(p.side, 'left');
  assert.ok(p.x + FLOAT_PANEL_PAD >= 4);
  assert.ok(p.y + FLOAT_PANEL_PAD >= 4);
  assert.ok(p.y + FLOAT_PANEL_PAD + FLOAT_BUBBLE_H <= wa.height - 4);
  // 尾巴仍应指向图标中心（clamp 到安全范围）
  assert.ok(p.tail >= 26 && p.tail <= FLOAT_BUBBLE_H - 26);
});

test('float 定位：屏幕左下角 → 气泡在右，尾巴靠近底部但仍指向图标中心', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  const p = computeFloatPanelPlacement({ icon: icon(10, 1040 - FLOAT_ICON_SIZE - 10), workArea: wa });
  assert.equal(p.side, 'left');
  assert.ok(p.x + FLOAT_PANEL_PAD >= 4);
  assert.ok(p.y + FLOAT_PANEL_PAD + FLOAT_BUBBLE_H <= wa.height - 4);
  assert.ok(p.tail > FLOAT_BUBBLE_H / 2);
});

test('float 定位：带偏移的副屏工作区（负坐标 / 不同原点）仍以内侧为准', () => {
  const wa = { x: -1920, y: 100, width: 1920, height: 1040 };
  const p = computeFloatPanelPlacement({ icon: icon(-1920 + 10, 100 + 10), workArea: wa });
  assert.equal(p.side, 'left');
  assert.ok(p.x + FLOAT_PANEL_PAD >= wa.x + 4);
  assert.ok(p.y + FLOAT_PANEL_PAD >= wa.y + 4);
  const q = computeFloatPanelPlacement({ icon: icon(-1920 + 1920 - FLOAT_ICON_SIZE - 10, 100 + 1040 - FLOAT_ICON_SIZE - 10), workArea: wa });
  assert.equal(q.side, 'right');
  assert.ok(q.x + FLOAT_PANEL_PAD + FLOAT_BUBBLE_W <= wa.x + wa.width - 4);
  assert.ok(q.y + FLOAT_PANEL_PAD + FLOAT_BUBBLE_H <= wa.y + wa.height - 4);
});

test('float 定位：窄屏放不下水平气泡时改放垂直方向（top / bottom）并在对应边出尾巴', () => {
  const wa = { x: 0, y: 0, width: 300, height: 1000 };
  const below = computeFloatPanelPlacement({ icon: icon(118, 100), workArea: wa });
  assert.equal(below.side, 'top');
  // 气泡顶边 = panel.y + pad = 图标底边 + gap
  assert.equal(below.y + FLOAT_PANEL_PAD, 100 + FLOAT_ICON_SIZE + FLOAT_PANEL_GAP);
  const iconCx = 118 + FLOAT_ICON_SIZE / 2;
  assert.equal(below.tail, Math.round(iconCx - (below.x + FLOAT_PANEL_PAD)));
  assert.ok(below.tail >= 26 && below.tail <= FLOAT_BUBBLE_W - 26);

  const above = computeFloatPanelPlacement({ icon: icon(118, 600), workArea: wa });
  assert.equal(above.side, 'bottom');
  assert.equal(above.y + FLOAT_PANEL_PAD + FLOAT_BUBBLE_H, 600 - FLOAT_PANEL_GAP);
});

test('float 定位：尾巴偏移始终 clamp 在气泡圆角安全范围内', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  for (const [x, y] of [[10, 10], [1832, 10], [10, 880], [1832, 880], [900, 10], [900, 880]]) {
    const p = computeFloatPanelPlacement({ icon: icon(x, y), workArea: wa });
    const max = (p.side === 'left' || p.side === 'right') ? FLOAT_BUBBLE_H - 26 : FLOAT_BUBBLE_W - 26;
    assert.ok(p.tail >= 26 && p.tail <= max, `tail ${p.tail} in range for ${p.side} at ${x},${y}`);
    assert.ok(['left', 'right', 'top', 'bottom'].includes(p.side));
  }
});
