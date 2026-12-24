(function () {
  const api = window.dshMikan;
  const wrap = document.getElementById('wrap');
  const badge = document.getElementById('badge');
  if (!api || !wrap) return;

  if (api.onFloatUnread) {
    api.onFloatUnread((d) => {
      const n = Number(d && d.count) || 0;
      badge.textContent = String(n > 99 ? '99+' : n);
      badge.classList.toggle('hidden', n <= 0);
      wrap.title = n > 0 ? `追番助手 · ${n} 条未读消息（单击固定对话框 / 双击打开主窗口）` : '追番助手 · 单击固定对话框 / 双击打开主窗口 / 拖动移动';
    });
  }

  wrap.addEventListener('mouseenter', () => api.floatHover('icon', true));
  wrap.addEventListener('mouseleave', () => api.floatHover('icon', false));

  let drag = null;
  let justDragged = false;
  wrap.addEventListener('mousedown', async (e) => {
    if (e.button !== 0) return;
    let pos = { x: 0, y: 0 };
    try { pos = await api.floatGetPos(); } catch { /* ignore */ }
    drag = { sx: e.screenX, sy: e.screenY, x: Number(pos.x) || 0, y: Number(pos.y) || 0, moved: false };
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!drag) return;
    const dx = e.screenX - drag.sx;
    const dy = e.screenY - drag.sy;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (drag.moved) api.floatSetPos(drag.x + dx, drag.y + dy);
  });
  window.addEventListener('mouseup', () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (moved) {
      justDragged = true;
      setTimeout(() => { justDragged = false; }, 300);
    }
  });

  wrap.addEventListener('click', (e) => {
    if (justDragged) { e.stopPropagation(); return; }
    api.floatTogglePin();
  });
  wrap.addEventListener('dblclick', (e) => {
    e.preventDefault();
    api.floatOpenMain('follow');
  });
})();
