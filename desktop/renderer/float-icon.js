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

  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let justDragged = false;
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    try { api.floatDragEnd(); } catch { /* ignore */ }
    if (moved) {
      justDragged = true;
      setTimeout(() => { justDragged = false; }, 320);
    }
  };
  wrap.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    moved = false;
    startX = e.screenX;
    startY = e.screenY;
    try { wrap.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    try { api.floatDragStart(); } catch { /* ignore */ }
    e.preventDefault();
  });
  wrap.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    if (Math.abs(e.screenX - startX) + Math.abs(e.screenY - startY) > 4) moved = true;
    if (moved) { try { api.floatDragMove(); } catch { /* ignore */ } }
  });
  wrap.addEventListener('pointerup', endDrag);
  wrap.addEventListener('pointercancel', endDrag);
  window.addEventListener('blur', endDrag);

  wrap.addEventListener('click', (e) => {
    if (justDragged) { e.stopPropagation(); return; }
    api.floatTogglePin();
  });
  wrap.addEventListener('dblclick', (e) => {
    e.preventDefault();
    api.floatOpenMain('follow');
  });
})();
