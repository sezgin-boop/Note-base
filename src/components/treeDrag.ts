import { useEffect } from 'react';
import { create } from 'zustand';
import { haptic } from '../ui';
import { useStore } from '../store';
import { boardCardAt, highlightSlot } from './dropTargets';

/*
 * Rearranging boards in the sidebar. Press and drag a board (touch: press and hold first, so the list
 * still scrolls): the rows slide apart to open a gap where it will land, or the row under it lights up
 * when it will go inside that board. The top and bottom third of a row mean "before" / "after" it,
 * the middle means "inside". Dropping on the open board's canvas puts it inside that board.
 */

const ROW = 34;
const INDENT = 14;
const HOLD_MS = 380;
const SLOP_MOUSE = 6;
const SLOP_TOUCH = 9;

interface Row {
  id: string;
  depth: number;
  parent: string | null;
  top: number;
  height: number;
}

interface Drop {
  /** Where it lands: the parent, and the sibling it goes before (null: last). */
  parent: string | null;
  before: string | null;
  /** 'into' lights up a row; 'gap' opens a gap; 'stay' is its own place. */
  kind: 'into' | 'gap' | 'stay' | 'canvas';
}

interface TreeDragState {
  dragId: string | null;
  /** Vertical shift (px) of each row while a gap opens. */
  shifts: Record<string, number>;
  into: string | null;
  gap: { top: number; left: number; height: number } | null;
  ghost: { x: number; y: number; icon: string; name: string; w: number } | null;
  /** Open this board's folder (it just received a board). */
  reveal: string | null;
}

export const useTreeDrag = create<TreeDragState>(() => ({
  dragId: null,
  shifts: {},
  into: null,
  gap: null,
  ghost: null,
  reveal: null,
}));
const idle: Partial<TreeDragState> = { dragId: null, shifts: {}, into: null, gap: null, ghost: null };

let suppressClickUntil = 0;
/** True right after a drag ended, so the click that follows the release doesn't open the board. */
export const justDragged = () => Date.now() < suppressClickUntil;

interface Session {
  id: string;
  pointer: number;
  touch: boolean;
  x0: number;
  y0: number;
  timer?: ReturnType<typeof setTimeout>;
  started: boolean;
  tree: HTMLElement;
  rows: Row[];
  start: number; // index of the dragged row in rows
  drop: Drop | null;
  x: number;
  y: number;
  raf?: number;
  off: () => void;
}
let session: Session | null = null;
/** Whether a drag is under way (the list must not scroll with the finger then). */
export const dragging = () => !!session?.started;

function measure(tree: HTMLElement, dragId: string): { rows: Row[]; start: number } {
  const base = tree.getBoundingClientRect().top - tree.scrollTop;
  const boards = useStore.getState().boards;
  const rows: Row[] = [];
  tree.querySelectorAll<HTMLElement>('.tree-item[data-board-id]').forEach((el) => {
    const r = el.getBoundingClientRect();
    const id = el.dataset.boardId!;
    rows.push({
      id,
      depth: Number(el.dataset.depth ?? 0),
      parent: boards.find((b) => b.id === id)?.parentId ?? null,
      top: r.top - base,
      height: r.height || ROW,
    });
  });
  return { rows, start: rows.findIndex((r) => r.id === dragId) };
}

/** Work out where the board would land with the pointer at `y` (list coordinates), and how the rows move. */
function plan(s: Session, y: number): { drop: Drop | null; g: number; depth: number } {
  const { rows, start } = s;
  const store = useStore.getState();
  const can = (parent: string | null) => store.canMoveBoard(s.id, parent);
  const stay = {
    drop: { parent: rows[start]?.parent ?? null, before: null, kind: 'stay' } as Drop,
    g: start,
    depth: rows[start]?.depth ?? 0,
  };
  if (!rows.length) return stay;
  const last = rows[rows.length - 1];
  // Below the list: last place at the top level.
  if (y >= last.top + last.height)
    return can(null) ? { drop: { parent: null, before: null, kind: 'gap' }, g: rows.length, depth: 0 } : stay;
  let i = rows.findIndex((r) => y < r.top + r.height);
  if (i < 0) i = rows.length - 1;
  const row = rows[i];
  if (i === start) return stay;
  const frac = Math.max(0, (y - row.top) / row.height);
  // The next sibling after row i (the board it would go before when put right after it).
  const boards = store.boards;
  const nextSibling = (r: Row) => {
    const sibs = boards.filter((b) => (b.parentId ?? null) === r.parent && b.id !== s.id);
    const at = sibs.findIndex((b) => b.id === r.id);
    return sibs[at + 1]?.id ?? null;
  };
  const hasKids = rows[i + 1]?.depth > row.depth;
  let kind: 'before' | 'after' | 'into' = frac < 0.3 ? 'before' : frac > 0.7 ? 'after' : 'into';
  if (kind === 'into' && !can(row.id)) kind = frac < 0.5 ? 'before' : 'after';
  if (kind === 'into') return { drop: { parent: row.id, before: null, kind: 'into' }, g: start, depth: row.depth + 1 };
  if (kind === 'before') {
    // Right after the dragged board's own row it would not move at all.
    return can(row.parent)
      ? { drop: { parent: row.parent, before: row.id, kind: 'gap' }, g: i, depth: row.depth }
      : { drop: null, g: start, depth: 0 };
  }
  // "After" an open board with sub-boards: first inside it. Otherwise next to it, after its sub-boards' place.
  if (hasKids && can(row.id)) {
    const first = boards.find((b) => b.parentId === row.id && b.id !== s.id);
    return { drop: { parent: row.id, before: first?.id ?? null, kind: 'gap' }, g: i + 1, depth: row.depth + 1 };
  }
  return can(row.parent)
    ? { drop: { parent: row.parent, before: nextSibling(row), kind: 'gap' }, g: i + 1, depth: row.depth }
    : { drop: null, g: start, depth: 0 };
}

function render(s: Session) {
  const rect = s.tree.getBoundingClientRect();
  const y = s.y - rect.top + s.tree.scrollTop;
  const over = document.elementFromPoint(s.x, s.y);
  const onCanvas = !!over?.closest('.canvas');
  const store = useStore.getState();
  const name = store.boards.find((b) => b.id === s.id);
  const ghost = { x: s.x, y: s.y, icon: name?.icon ?? '📁', name: name?.name ?? '', w: Math.min(220, rect.width) };
  if (onCanvas) {
    // Over the open board: it lands inside that board (or inside the board card it is over).
    const card = boardCardAt(s.x, s.y);
    highlightSlot(card?.querySelector<HTMLElement>('.board-card') ?? null);
    s.drop = { parent: null, before: null, kind: 'canvas' };
    useTreeDrag.setState({ ghost, shifts: {}, into: null, gap: null });
    return;
  }
  highlightSlot(null);
  const { drop, g, depth } = plan(s, y);
  s.drop = drop;
  const { rows, start } = s;
  const H = rows[start]?.height ?? ROW;
  const shifts: Record<string, number> = {};
  rows.forEach((r, k) => {
    if (k === start) return;
    const d = (k > start ? -H : 0) + (k >= g ? H : 0);
    if (d) shifts[r.id] = d;
  });
  let gap: TreeDragState['gap'] = null;
  if (drop?.kind === 'gap') {
    const lastBottom = rows.length ? rows[rows.length - 1].top + rows[rows.length - 1].height : 0;
    const top = g <= start ? rows[g].top : (g < rows.length ? rows[g].top : lastBottom) - H;
    gap = { top, left: 4 + depth * INDENT, height: H };
  }
  useTreeDrag.setState({ ghost, shifts, into: drop?.kind === 'into' ? drop.parent : null, gap });
}

function finish(commit: boolean) {
  const s = session;
  if (!s) return;
  session = null;
  clearTimeout(s.timer);
  if (s.raf) cancelAnimationFrame(s.raf);
  s.off();
  document.body.classList.remove('tree-dragging');
  highlightSlot(null);
  if (!s.started) return;
  suppressClickUntil = Date.now() + 350;
  const drop = s.drop;
  useTreeDrag.setState({ ...idle });
  if (!commit || !drop || drop.kind === 'stay') return;
  const store = useStore.getState();
  if (drop.kind === 'canvas') {
    window.dispatchEvent(new CustomEvent('nb:board-drop', { detail: { id: s.id, x: s.x, y: s.y } }));
    return;
  }
  haptic();
  void store.moveBoard(s.id, drop.parent, undefined, drop.before);
  if (drop.parent) useTreeDrag.setState({ reveal: drop.parent });
}

function begin(s: Session) {
  if (s.started || !session) return;
  s.started = true;
  haptic();
  document.body.classList.add('tree-dragging');
  getSelection()?.removeAllRanges();
  useTreeDrag.setState({ dragId: s.id });
  // The rows rearrange now (the dragged board's sub-boards fold away); measure once that has happened.
  requestAnimationFrame(() => {
    if (session !== s) return;
    Object.assign(s, measure(s.tree, s.id));
    render(s);
    scroll(s);
  });
}

/** Near the top or bottom of the list, it scrolls along so a board can travel far. */
function scroll(s: Session) {
  if (session !== s) return;
  const r = s.tree.getBoundingClientRect();
  const EDGE = 44;
  const dy = s.y < r.top + EDGE ? -(r.top + EDGE - s.y) / 3 : s.y > r.bottom - EDGE ? (s.y - (r.bottom - EDGE)) / 3 : 0;
  if (dy && s.x >= r.left && s.x <= r.right) {
    s.tree.scrollTop += Math.max(-14, Math.min(14, dy));
    render(s);
  }
  s.raf = requestAnimationFrame(() => scroll(s));
}

/** Props for a sidebar row: press and drag to rearrange (a plain click still opens the board). */
export function rowDragStart(e: React.PointerEvent, id: string, tree: HTMLElement | null) {
  if (!tree || session || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
  if ((e.target as HTMLElement).closest('button, input, .move-picker')) return;
  if (useStore.getState().readOnly) return;
  const touch = e.pointerType !== 'mouse';
  const s: Session = {
    id,
    pointer: e.pointerId,
    touch,
    x0: e.clientX,
    y0: e.clientY,
    started: false,
    tree,
    rows: [],
    start: -1,
    drop: null,
    x: e.clientX,
    y: e.clientY,
    off: () => {},
  };
  session = s;
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== s.pointer) return;
    s.x = ev.clientX;
    s.y = ev.clientY;
    if (!s.started) {
      const far = Math.hypot(s.x - s.x0, s.y - s.y0) > (touch ? SLOP_TOUCH : SLOP_MOUSE);
      if (!far) return;
      // A finger that moved before the hold is scrolling the list.
      if (touch) return finish(false);
      begin(s);
      return;
    }
    if (s.rows.length) render(s);
  };
  const up = (ev: PointerEvent) => ev.pointerId === s.pointer && finish(ev.type === 'pointerup');
  const key = (ev: KeyboardEvent) => ev.key === 'Escape' && finish(false);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  window.addEventListener('keydown', key);
  s.off = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    window.removeEventListener('keydown', key);
  };
  if (touch) s.timer = setTimeout(() => begin(s), HOLD_MS);
}

/** Keeps the list from scrolling under a finger that is dragging a board (needs a non-passive listener). */
export function useTreeTouchLock(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stop = (e: TouchEvent) => dragging() && e.cancelable && e.preventDefault();
    el.addEventListener('touchmove', stop, { passive: false });
    return () => el.removeEventListener('touchmove', stop);
  }, [ref]);
}
