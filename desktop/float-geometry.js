/**
 * 悬浮窗几何计算（纯函数，无 Electron 依赖，便于单测）。
 * 所有尺寸/坐标均为 Electron DIP；窗口在跨不同缩放比例的显示器间移动时由 Electron 换算 DIP，
 * 因此这里只需要按 DIP 做好边界钳制、方向和尾巴偏移即可。
 */
export const FLOAT_ICON_SIZE = 64;
export const FLOAT_PANEL_PAD = 12;
export const FLOAT_BUBBLE_W = 348;
export const FLOAT_BUBBLE_H = 428;
export const FLOAT_PANEL_GAP = 6;

/**
 * 根据图标矩形与所在显示器工作区，计算气泡窗位置（含透明 padding 的窗口坐标）与尾巴位置。
 * 返回 { x, y, width, height, side, tail }：
 * - side 是尾巴所在的边：left/right 表示气泡在图标右侧/左侧；top/bottom 表示气泡在图标下方/上方
 * - tail 是尾巴在对应边上的像素偏移（left/right 时为距气泡顶部，top/bottom 时为距气泡左侧）
 */
export function computeFloatPanelPlacement({
  icon,
  workArea,
  bubbleW = FLOAT_BUBBLE_W,
  bubbleH = FLOAT_BUBBLE_H,
  pad = FLOAT_PANEL_PAD,
  gap = FLOAT_PANEL_GAP,
}) {
  const iconCx = icon.x + icon.width / 2;
  const iconCy = icon.y + icon.height / 2;
  const wa = workArea;
  const room = [
    { side: 'left', space: wa.x + wa.width - (icon.x + icon.width) },
    { side: 'right', space: icon.x - wa.x },
    { side: 'top', space: wa.y + wa.height - (icon.y + icon.height) },
    { side: 'bottom', space: icon.y - wa.y },
  ];
  const sizeOf = (s) => (s === 'left' || s === 'right' ? bubbleW : bubbleH);
  // 优先水平方向放得下的一侧；否则垂直方向；再不行选剩余空间最大的一侧（clamp 在工作区内）
  const pick = room.find((r) => (r.side === 'left' || r.side === 'right') && r.space >= bubbleW + gap)
    || room.find((r) => (r.side === 'top' || r.side === 'bottom') && r.space >= bubbleH + gap)
    || room.slice().sort((a, b) => (b.space - sizeOf(b.side)) - (a.space - sizeOf(a.side)))[0];
  const side = pick.side;
  let x;
  let y;
  let tail;
  if (side === 'left' || side === 'right') {
    x = side === 'left' ? (icon.x + icon.width + gap - pad) : (icon.x - gap - bubbleW - pad);
    y = iconCy - bubbleH / 2 - pad;
    x = Math.max(wa.x + 4 - pad, Math.min(x, wa.x + wa.width - bubbleW - pad - 4));
    y = Math.max(wa.y + 4 - pad, Math.min(y, wa.y + wa.height - bubbleH - pad - 4));
    tail = Math.max(26, Math.min(bubbleH - 26, Math.round(iconCy - (y + pad))));
  } else {
    x = iconCx - bubbleW / 2 - pad;
    y = side === 'top' ? (icon.y + icon.height + gap - pad) : (icon.y - gap - bubbleH - pad);
    x = Math.max(wa.x + 4 - pad, Math.min(x, wa.x + wa.width - bubbleW - pad - 4));
    y = Math.max(wa.y + 4 - pad, Math.min(y, wa.y + wa.height - bubbleH - pad - 4));
    tail = Math.max(26, Math.min(bubbleW - 26, Math.round(iconCx - (x + pad))));
  }
  return { x: Math.round(x), y: Math.round(y), width: bubbleW + pad * 2, height: bubbleH + pad * 2, side, tail };
}
