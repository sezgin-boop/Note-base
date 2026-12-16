import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type EdgeChange,
  type NodeChange,
  type XYPosition,
} from '@xyflow/react';
import { nanoid } from 'nanoid';
import { create } from 'zustand';
import { AUTO_HEIGHT, makeCard } from './cards';
import type { RemoteComment, SharedBundle } from './cloud';
import * as db from './db';
import { applyHidden, collapseFrame, expandFrame, sectionContents, sectionMembers, sectionsHolding } from './sections';
import { mergeBoards, sameContent } from './merge';
import { buildTemplate, type TemplateId } from './templates';
import { toast } from './ui';
import type { BoardContent, BoardMeta, CardData, CardEdge, CardNode, CardType, MediaRef } from './types';

interface Snapshot {
  nodes: CardNode[];
  edges: CardEdge[];
  /** This step also moved a board into another one (undoing it moves the board back). */
  move?: BoardMove;
}

/** A board put inside another: its parent before / after, and the other boards whose cards changed. */
interface BoardMove {
  id: string;
  before: string | null;
  after: string | null;
  /** The order of all boards in the sidebar before / after (when the move also chose a place in the list). */
  order?: { before: string[]; after: string[] };
  stored: Record<string, { before: BoardContent; after: BoardContent }>;
}

export type Panel =
  | 'jobs'
  | 'search'
  | 'share'
  | 'account'
  | 'install'
  | 'calendar'
  | 'capture'
  | 'details'
  | 'export'
  | 'ai'
  | 'style'
  | 'templates'
  | 'phone'
  | null;
export type Theme = 'system' | 'dark' | 'light';
export type Palette = 'violet' | 'fire' | 'ocean' | 'forest' | 'rose' | 'gold' | 'aurora' | 'mono';
export type Background = 'dots' | 'grid' | 'none';

export interface MenuState {
  x: number;
  y: number;
  kind: 'node' | 'pane' | 'edge';
  id?: string;
  /** Flow position under the cursor (used to place new cards from the pane menu). */
  at?: XYPosition;
}

/** A read-only board tree opened from a share link. */
export interface SharedView {
  shareId: string;
  allowComments: boolean;
  contents: Record<string, BoardContent>;
}

interface State {
  ready: boolean;
  boards: BoardMeta[];
  currentId: string;
  nodes: CardNode[];
  edges: CardEdge[];
  viewport?: BoardContent['viewport'];
  past: Snapshot[];
  future: Snapshot[];
  /** Full-screen view; `photos` / `index` when opened from a card with several photos. */
  lightbox: { src: string; kind: 'image' | 'video'; photos?: MediaRef[]; index?: number } | null;
  panel: Panel;
  sidebar: boolean;
  focusId: string | null;
  menu: MenuState | null;
  background: Background;
  readOnly: boolean;
  shared: SharedView | null;
  /** Comments clients left through share links, for the open board, by card id. */
  clientComments: Record<string, RemoteComment[]>;
  /** Card whose details (schedule, tags) are being edited. */
  detailsId: string | null;
  /** Only cards with this tag are highlighted. */
  tagFilter: string | null;
  theme: Theme;
  /** Color theme of the whole app (on this device). */
  palette: Palette;
  /** Cards animating while a section folds or unfolds (not saved). */
  fx: Record<string, SectionFx>;

  init: () => Promise<void>;
  initShared: (bundle: SharedBundle, shareId: string) => Promise<void>;
  openBoard: (id: string) => Promise<void>;
  /**
   * Show the board's stored content again (after a sync changed it). `base` is what the board held
   * when the sync started: edits made since then are merged in rather than lost.
   */
  reloadBoard: (id: string, base?: BoardContent) => Promise<void>;
  createBoard: (opts: { name: string; parentId: string | null; icon?: string; template?: TemplateId }) => Promise<string>;
  renameBoard: (id: string, patch: Partial<Pick<BoardMeta, 'name' | 'icon' | 'shareId' | 'shareComments'>>) => void;
  removeBoard: (id: string) => Promise<void>;
  /** Whether `id` may be put inside `parentId` (not itself, nor one of its own sub-boards). */
  canMoveBoard: (id: string, parentId: string | null) => boolean;
  /**
   * Put a board inside another one (or back at the top level with null). Its card moves along:
   * it leaves the old parent board and shows up on the new one (at `at`, or beside the cards there).
   */
  /**
   * Put a board inside `parentId` (null: top level). `at` places its card on that board's canvas.
   * `beforeId` also picks its place in the sidebar list: before that sibling (null: last, undefined: keep the order).
   */
  moveBoard: (id: string, parentId: string | null, at?: XYPosition, beforeId?: string | null) => Promise<void>;

  onNodesChange: (changes: NodeChange<CardNode>[]) => void;
  onEdgesChange: (changes: EdgeChange<CardEdge>[]) => void;
  onConnect: (c: Connection) => void;
  setNodes: (fn: (nodes: CardNode[]) => CardNode[]) => void;
  setEdges: (fn: (edges: CardEdge[]) => CardEdge[]) => void;
  setViewport: (v: BoardContent['viewport']) => void;

  addCard: (type: CardType, position: XYPosition, data?: CardData) => CardNode;
  updateData: (id: string, patch: Partial<CardData>) => void;
  checkpoint: () => void;
  undo: () => void;
  redo: () => void;
  selectOnly: (id: string) => void;
  duplicateSelected: () => void;
  deleteSelected: () => void;
  /** Delete the selected sections together with every card inside them. */
  deleteSectionsWithContents: () => void;
  patchSelected: (fn: (n: CardNode) => CardNode) => void;

  setLightbox: (l: State['lightbox']) => void;
  setPanel: (p: Panel) => void;
  setMenu: (m: MenuState | null) => void;
  setBackground: (b: Background) => void;
  setClientComments: (c: RemoteComment[]) => void;
  toggleSidebar: () => void;
  openDetails: (id: string) => void;
  setTagFilter: (t: string | null) => void;
  setTheme: (t: Theme) => void;
  setPalette: (p: Palette) => void;
  /** Update a card that may live on a board that isn't open. */
  patchCard: (boardId: string, cardId: string, patch: Partial<CardData>) => Promise<void>;
  /** Add a card to any board (the open one or one stored on this device). */
  appendCard: (boardId: string, card: CardNode) => Promise<void>;
  /** Add a batch of cards and arrows (e.g. from an AI reply), selected, as one undo step. */
  insertCards: (nodes: CardNode[], edges: CardEdge[]) => void;
  ensureInbox: () => Promise<string>;
  focusCard: (boardId: string, cardId: string | null) => Promise<void>;
  /** Fold (open = false) or unfold sections, with animation. Works in shared views too (not saved there). */
  toggleSections: (ids: string[], open?: boolean) => void;
  /** Fold or unfold every section on the board. */
  setAllSections: (open: boolean) => void;
}

export interface SectionFx {
  /** out: folding into the section · in: unfolding from it · grow: the section bar resizing */
  k: 'in' | 'out' | 'grow';
  /** Stagger delay (ms) and the offset (px) the card travels toward / from the section's header. */
  d: number;
  tx: number;
  ty: number;
}

/** focusId value meaning "zoom to the current selection". */
export const SELECTION = '__selection__';

export const isPhone = () => window.matchMedia('(max-width: 720px)').matches;

let pendingFocus: string | null = null;
/** True for a freshly added card, so its main field can grab keyboard focus. */
export const takeFocus = (id: string) => pendingFocus === id;
let createdAt = 0;
/** Keystrokes right after adding a card belong to that card, not to the single-key shortcuts. */
export const justCreated = () => Date.now() - createdAt < 600;

/** Older boards stored fixed heights on auto-sizing cards; let them follow their content. */
/** From this many cards on, a board only draws what's on screen and simplifies cards when zoomed far out. */
export const BIG_BOARD = 150;

/**
 * Crash-loop guard: while a big board is being opened, remember which one. If the browser kills the
 * page meanwhile (a phone running out of memory), the next start doesn't open that board again.
 */
const OPENING = 'notebase:opening';
function markOpening(id: string, cards: number) {
  if (cards <= BIG_BOARD) return;
  try {
    localStorage.setItem(OPENING, id);
    setTimeout(() => localStorage.getItem(OPENING) === id && localStorage.removeItem(OPENING), 10_000);
  } catch {
    /* private mode */
  }
}

// Cards by id, built once per nodes array (each card looks itself up on every change).
const indexCache = new WeakMap<CardNode[], Map<string, CardNode>>();
export function nodeIndex(nodes: CardNode[]): Map<string, CardNode> {
  let map = indexCache.get(nodes);
  if (!map) indexCache.set(nodes, (map = new Map(nodes.map((n) => [n.id, n]))));
  return map;
}

const normalize = (nodes: CardNode[]) =>
  nodes.map((n) => (AUTO_HEIGHT.has(n.type as CardType) && n.height !== undefined ? { ...n, height: undefined } : n));

const FOLD_MS = 400;
const UNFOLD_MS = 900;
let fxTimer: ReturnType<typeof setTimeout> | undefined;
const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (v: number, max: number) => Math.max(-max, Math.min(max, v));

let initPromise: Promise<void> | undefined;
let lastDataCheckpoint = { id: '', at: 0 };

export const useStore = create<State>((set, get) => {
  const snapshot = (): Snapshot => ({ nodes: get().nodes, edges: get().edges });
  const editable = () => !get().readOnly;

  const collectDescendants = (id: string): string[] => {
    const kids = get().boards.filter((b) => b.parentId === id);
    return [id, ...kids.flatMap((k) => collectDescendants(k.id))];
  };

  /** Give a board a new parent in the board list. */
  const setParent = async (id: string, parentId: string | null) => {
    const boards = get().boards.map((b) => (b.id === id ? { ...b, parentId, updatedAt: Date.now() } : b));
    set({ boards });
    await db.saveIndex(boards);
  };

  /** `boards` with one board taken out and put under `parentId`, before the sibling `beforeId` (null: after the last sibling). */
  const placeBoard = (boards: BoardMeta[], id: string, parentId: string | null, beforeId: string | null): BoardMeta[] => {
    const me = boards.find((b) => b.id === id)!;
    const rest = boards.filter((b) => b.id !== id);
    let at = beforeId ? rest.findIndex((b) => b.id === beforeId) : -1;
    if (at < 0) {
      let last = -1;
      rest.forEach((b, i) => (b.parentId ?? null) === parentId && (last = i));
      at = last < 0 ? rest.length : last + 1;
    }
    return [...rest.slice(0, at), { ...me, parentId }, ...rest.slice(at)];
  };
  /** The sidebar order restored from a list of ids (boards not in it keep their relative place at the end). */
  const inOrder = (boards: BoardMeta[], ids: string[]) => {
    const pos = new Map(ids.map((x, i) => [x, i]));
    return [...boards].sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9));
  };

  /** Put a moved board (and the other boards' cards) back as they were before or after the move. */
  const replayMove = async (move: BoardMove, side: 'before' | 'after') => {
    const parent = move[side];
    const now = get().boards.find((b) => b.id === move.id);
    if (now && (now.parentId ?? null) !== parent && (parent === null || get().boards.some((b) => b.id === parent)))
      await setParent(move.id, parent);
    if (move.order) {
      const boards = inOrder(get().boards, move.order[side]);
      set({ boards });
      await db.saveIndex(boards);
    }
    for (const [boardId, content] of Object.entries(move.stored)) {
      if (!get().boards.some((b) => b.id === boardId)) continue;
      await db.withBoards(async () => {
        await db.saveBoard(boardId, content[side]);
        touchBoard(boardId);
      });
    }
    const board = get().boards.find((b) => b.id === move.id);
    const where = parent ? get().boards.find((b) => b.id === parent) : null;
    if (board && move.before === move.after) {
      toast(side === 'before' ? `“${board.name}” is back in its old place` : `“${board.name}” is back in its new place`);
    } else if (board) {
      const place = where ? `inside “${where.icon} ${where.name}”` : 'at the top level';
      toast(side === 'before' ? `“${board.name}” is back ${place}` : `“${board.name}” is ${place} again`);
    }
  };

  return {
    ready: false,
    boards: [],
    currentId: '',
    nodes: [],
    edges: [],
    past: [],
    future: [],
    lightbox: null,
    panel: null,
    // Phones start with the sidebar closed; desktop remembers the last choice.
    sidebar: isPhone() ? false : localStorage.getItem('notebase:sidebar') !== '0',
    focusId: null,
    menu: null,
    background: (localStorage.getItem('notebase:bg') as Background) || 'dots',
    readOnly: false,
    shared: null,
    clientComments: {},
    detailsId: null,
    tagFilter: null,
    theme: (localStorage.getItem('notebase:theme') as Theme) || 'system',
    palette: (localStorage.getItem('notebase:palette') as Palette) || 'violet',
    fx: {},

    init: () =>
      (initPromise ??= (async () => {
        let boards = await db.loadIndex();
        set({ boards });
        if (!boards.length) {
          // First run: a home board with a sample video project inside it.
          const home = await get().createBoard({ name: 'Home', parentId: null, icon: '🏠', template: 'welcome' });
          const sample = await get().createBoard({
            name: 'Sample: YouTube video',
            parentId: home,
            icon: '🎬',
            template: 'video',
          });
          const content = await db.loadBoard(home);
          content.nodes = content.nodes.map((n) => (n.type === 'board' ? { ...n, data: { ...n.data, boardId: sample } } : n));
          await db.saveBoard(home, content);
          boards = get().boards;
        }
        const last = localStorage.getItem('notebase:last');
        const crashed = localStorage.getItem(OPENING);
        localStorage.removeItem(OPENING);
        const usable = boards.filter((b) => b.id !== crashed);
        const start = usable.find((b) => b.id === last) ?? usable.find((b) => !b.parentId) ?? usable[0] ?? boards[0];
        await get().openBoard(start.id);
        if (crashed && crashed !== start.id) {
          const name = boards.find((b) => b.id === crashed)?.name ?? 'a board';
          setTimeout(
            () => toast(`Notebase closed while opening “${name}” last time, so it opened “${start.name}” instead.`, 8000),
            800,
          );
        }
        set({ ready: true });
      })()),

    initShared: async (bundle, shareId) => {
      const contents = Object.fromEntries(bundle.boards.map((b) => [b.id, b.content ?? { nodes: [], edges: [] }]));
      const boards: BoardMeta[] = bundle.boards.map(({ content, ...meta }) => ({
        ...meta,
        // The shared board is the root of what the viewer sees.
        parentId: meta.id === bundle.root ? null : meta.parentId,
      }));
      const clientComments: Record<string, RemoteComment[]> = {};
      for (const c of bundle.comments) (clientComments[c.nodeId] ??= []).push(c);
      set({ readOnly: true, shared: { shareId, allowComments: bundle.allowComments, contents }, boards, clientComments });
      await get().openBoard(bundle.root);
      set({ ready: true });
    },

    openBoard: async (id) => {
      const shared = get().shared;
      const content = shared ? (shared.contents[id] ?? { nodes: [], edges: [] }) : await db.loadBoard(id);
      if (!shared) localStorage.setItem('notebase:last', id);
      if (!shared) markOpening(id, content.nodes.length);
      pendingFocus = null;
      set({
        currentId: id,
        nodes: applyHidden(normalize(content.nodes)),
        edges: content.edges,
        viewport: shared ? undefined : content.viewport,
        past: [],
        future: [],
        menu: null,
        ...(shared ? {} : { clientComments: {} }),
      });
    },

    reloadBoard: async (id, base) => {
      if (id !== get().currentId) return;
      let content = await db.loadBoard(id);
      const now = { nodes: cleanNodes(get().nodes), edges: cleanEdges(get().edges) };
      // Typed or moved something while the sync was running: keep it on top of what arrived.
      const editedMeanwhile = !!base && !sameContent(base, now);
      if (editedMeanwhile) content = mergeBoards(base, now, content);
      markOpening(id, content.nodes.length);
      const selected = new Set(
        get()
          .nodes.filter((n) => n.selected)
          .map((n) => n.id),
      );
      set({
        nodes: applyHidden(normalize(content.nodes)).map((n) => (selected.has(n.id) ? { ...n, selected: true } : n)),
        edges: content.edges,
      });
      // Merged-in edits still have to be saved (and synced); otherwise this is what's stored.
      if (!editedMeanwhile) markSaved(id, get().nodes, get().edges);
    },

    createBoard: async ({ name, parentId, icon = '📁', template }) => {
      const id = nanoid(10);
      const meta: BoardMeta = { id, name, icon, parentId, updatedAt: Date.now() };
      await db.saveBoard(id, template ? buildTemplate(template) : { nodes: [], edges: [] });
      const boards = [...get().boards, meta];
      set({ boards });
      await db.saveIndex(boards);
      return id;
    },

    renameBoard: (id, patch) => {
      if (!editable()) return;
      const boards = get().boards.map((b) => (b.id === id ? { ...b, ...patch, updatedAt: Date.now() } : b));
      set({ boards });
      db.saveIndex(boards);
    },

    removeBoard: async (id) => {
      const ids = new Set(collectDescendants(id));
      const parent = get().boards.find((b) => b.id === id)?.parentId ?? null;
      const boards = get().boards.filter((b) => !ids.has(b.id));
      await Promise.all([...ids].map((i) => db.deleteBoard(i)));
      await db.saveIndex(boards);
      set({ boards });
      if (ids.has(get().currentId)) {
        const next = parent ?? boards[0]?.id;
        if (next) await get().openBoard(next);
        else {
          initPromise = undefined;
          await get().init();
        }
      }
    },

    canMoveBoard: (id, parentId) => {
      const board = get().boards.find((b) => b.id === id);
      if (!board || !editable()) return false;
      if (parentId === null) return true;
      return get().boards.some((b) => b.id === parentId) && !collectDescendants(id).includes(parentId);
    },

    moveBoard: async (id, parentId, at, beforeId) => {
      if (!get().canMoveBoard(id, parentId)) return;
      const board = get().boards.find((b) => b.id === id)!;
      const from = board.parentId;
      const orderBefore = get().boards.map((b) => b.id);
      // Only the place in the list changes (same parent): no cards or board edit times are touched.
      if ((from ?? null) === parentId && beforeId !== undefined) {
        const boards = placeBoard(get().boards, id, parentId, beforeId);
        const after = boards.map((b) => b.id);
        if (after.join() === orderBefore.join()) return;
        set({
          boards,
          past: [
            ...get().past.slice(-60),
            { ...snapshot(), move: { id, before: from, after: parentId, stored: {}, order: { before: orderBefore, after } } },
          ],
          future: [],
        });
        await db.saveIndex(boards);
        return;
      }
      const isCard = (n: CardNode) => n.type === 'board' && n.data.boardId === id;
      // The whole move is one undo step on the open board, remembering the other boards it changed.
      const step: Snapshot = { ...snapshot(), move: { id, before: from, after: parentId, stored: {} } };
      // Edit a board's cards, whether it is the open one or stored.
      const editBoard = async (boardId: string, fn: (c: BoardContent) => BoardContent) => {
        if (boardId === get().currentId) {
          const next = fn({ nodes: get().nodes, edges: get().edges });
          set({ nodes: next.nodes, edges: next.edges });
          return;
        }
        await db.withBoards(async () => {
          const before = await db.loadBoard(boardId);
          const after = fn(before);
          step.move!.stored[boardId] = { before, after };
          await db.saveBoard(boardId, after);
          touchBoard(boardId);
        });
      };
      if (from !== parentId) await setParent(id, parentId);
      if (beforeId !== undefined) {
        const boards = placeBoard(get().boards, id, parentId, beforeId);
        set({ boards });
        await db.saveIndex(boards);
        step.move!.order = { before: orderBefore, after: boards.map((b) => b.id) };
      }
      if (from && from !== parentId)
        await editBoard(from, (c) => {
          const gone = new Set(c.nodes.filter(isCard).map((n) => n.id));
          if (!gone.size) return c;
          return {
            ...c,
            nodes: c.nodes.filter((n) => !gone.has(n.id)),
            edges: c.edges.filter((e) => !gone.has(e.source) && !gone.has(e.target)),
          };
        });
      if (parentId)
        await editBoard(parentId, (c) => {
          const existing = c.nodes.find(isCard);
          if (existing) return at ? { ...c, nodes: c.nodes.map((n) => (n === existing ? { ...n, position: at } : n)) } : c;
          // Beside what is already there: to the right of the cards, level with the top one.
          const shown = c.nodes.filter((n) => !n.hidden);
          const right = shown.length ? Math.max(...shown.map((n) => n.position.x + (n.width ?? n.measured?.width ?? 260))) : 0;
          const top = shown.length ? Math.min(...shown.map((n) => n.position.y)) : 0;
          const card = makeCard('board', at ?? { x: right + 60, y: top }, { boardId: id });
          return {
            ...c,
            nodes: [
              ...c.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)),
              { ...card, selected: parentId === get().currentId },
            ],
          };
        });
      set({ past: [...get().past.slice(-60), step], future: [] });
      const target = parentId ? get().boards.find((b) => b.id === parentId) : null;
      toast(
        `${target ? `“${board.name}” is now inside “${target.icon} ${target.name}”` : `“${board.name}” moved to the top level`} · Undo with ⌘Z`,
      );
    },

    onNodesChange: (changes) => {
      // Viewers may select and measure cards, nothing else.
      if (!editable()) changes = changes.filter((c) => c.type === 'select' || c.type === 'dimensions');
      if (changes.some((c) => c.type === 'remove')) get().checkpoint();
      let nodes = applyNodeChanges(changes, get().nodes);
      if (changes.some((c) => c.type === 'dimensions')) nodes = normalize(nodes);
      set({ nodes });
    },
    onEdgesChange: (changes) => {
      if (!editable()) changes = changes.filter((c) => c.type === 'select');
      if (changes.some((c) => c.type === 'remove')) get().checkpoint();
      set({ edges: applyEdgeChanges(changes, get().edges) });
    },
    onConnect: (c) => {
      if (!editable()) return;
      get().checkpoint();
      set({ edges: addEdge({ ...c, id: nanoid(10) }, get().edges) });
    },
    setNodes: (fn) => set({ nodes: fn(get().nodes) }),
    setEdges: (fn) => editable() && set({ edges: fn(get().edges) }),
    setViewport: (viewport) => set({ viewport }),

    addCard: (type, position, data) => {
      const node = { ...makeCard(type, position, data), selected: true };
      if (!editable()) return node;
      get().checkpoint();
      pendingFocus = node.id;
      createdAt = Date.now();
      set({ nodes: [...get().nodes.map((n) => ({ ...n, selected: false })), node] });
      return node;
    },

    updateData: (id, patch) => {
      if (!editable()) return;
      // Group rapid edits (typing) on the same card into a single undo step.
      const now = Date.now();
      if (lastDataCheckpoint.id !== id || now - lastDataCheckpoint.at > 1500) get().checkpoint();
      lastDataCheckpoint = { id, at: now };
      set({ nodes: get().nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)) });
    },

    checkpoint: () => set({ past: [...get().past.slice(-60), snapshot()], future: [] }),
    undo: () => {
      const { past, future } = get();
      const prev = past.at(-1);
      if (!prev || !editable()) return;
      const { move, ...content } = prev;
      set({ ...content, past: past.slice(0, -1), future: [{ ...snapshot(), move }, ...future] });
      if (move) void replayMove(move, 'before');
    },
    redo: () => {
      const { past, future } = get();
      const next = future[0];
      if (!next || !editable()) return;
      const { move, ...content } = next;
      set({ ...content, past: [...past, { ...snapshot(), move }], future: future.slice(1) });
      if (move) void replayMove(move, 'after');
    },

    selectOnly: (id) =>
      set({
        nodes: get().nodes.map((n) => (n.selected === (n.id === id) ? n : { ...n, selected: n.id === id })),
        edges: get().edges.map((e) => (e.selected ? { ...e, selected: false } : e)),
      }),
    duplicateSelected: () => {
      const selected = get().nodes.filter((n) => n.selected);
      if (!selected.length || !editable()) return;
      get().checkpoint();
      const copies = selected.map((n) => {
        const copy = {
          ...structuredClone(n),
          id: nanoid(10),
          position: { x: n.position.x + 30, y: n.position.y + 30 },
          selected: true,
        };
        // A copy of a folded section is an open, empty section (the cards stay with the original).
        if (copy.type === 'frame' && copy.data.collapsed) {
          const open = copy.data.openSize;
          const { collapsed, members, openSize, ...data } = copy.data;
          return { ...copy, data, zIndex: -1, ...(open ? { width: open.width, height: open.height } : {}) };
        }
        return copy;
      });
      set({ nodes: [...get().nodes.map((n) => ({ ...n, selected: false })), ...copies] });
    },
    deleteSelected: () => {
      if (!editable()) return;
      const ids = new Set(
        get()
          .nodes.filter((n) => n.selected)
          .map((n) => n.id),
      );
      if (!ids.size && !get().edges.some((e) => e.selected)) return;
      get().checkpoint();
      set({
        // Deleting a folded section brings its cards back rather than leaving them hidden.
        nodes: applyHidden(get().nodes.filter((n) => !ids.has(n.id))),
        edges: get().edges.filter((e) => !e.selected && !ids.has(e.source) && !ids.has(e.target)),
        menu: null,
      });
    },
    deleteSectionsWithContents: () => {
      if (!editable()) return;
      const nodes = get().nodes;
      const selected = nodes.filter((n) => n.selected);
      const frames = selected.filter((n) => n.type === 'frame').map((n) => n.id);
      if (!frames.length) return get().deleteSelected();
      const inside = sectionContents(nodes, frames);
      const ids = new Set([...selected.map((n) => n.id), ...inside]);
      get().checkpoint();
      set({
        nodes: applyHidden(nodes.filter((n) => !ids.has(n.id))),
        edges: get().edges.filter((e) => !e.selected && !ids.has(e.source) && !ids.has(e.target)),
        menu: null,
      });
      const what = frames.length > 1 ? `${frames.length} sections` : 'Section';
      toast(`${what} and ${inside.size} card${inside.size === 1 ? '' : 's'} inside deleted · Undo with ⌘Z`);
    },
    patchSelected: (fn) => {
      if (!editable()) return;
      get().checkpoint();
      set({ nodes: get().nodes.map((n) => (n.selected ? fn(n) : n)) });
    },

    setLightbox: (lightbox) => set({ lightbox }),
    setPanel: (panel) => set({ panel }),
    setMenu: (menu) => set({ menu }),
    setBackground: (background) => {
      localStorage.setItem('notebase:bg', background);
      set({ background });
    },
    setClientComments: (list) => {
      const clientComments: Record<string, RemoteComment[]> = {};
      for (const c of list) (clientComments[c.nodeId] ??= []).push(c);
      set({ clientComments });
    },
    toggleSidebar: () => {
      if (!isPhone()) localStorage.setItem('notebase:sidebar', get().sidebar ? '0' : '1');
      set({ sidebar: !get().sidebar });
    },
    openDetails: (detailsId) => set({ detailsId, panel: 'details', menu: null }),
    setTagFilter: (tagFilter) => set({ tagFilter }),
    setTheme: (theme) => {
      localStorage.setItem('notebase:theme', theme);
      set({ theme });
    },
    setPalette: (palette) => {
      localStorage.setItem('notebase:palette', palette);
      set({ palette });
    },

    patchCard: async (boardId, cardId, patch) => {
      if (!editable()) return;
      if (boardId === get().currentId) return get().updateData(cardId, patch);
      await db.withBoards(async () => {
        const content = await db.loadBoard(boardId);
        content.nodes = content.nodes.map((n) => (n.id === cardId ? { ...n, data: { ...n.data, ...patch } } : n));
        await db.saveBoard(boardId, content);
        touchBoard(boardId);
      });
    },

    appendCard: async (boardId, card) => {
      if (boardId === get().currentId) {
        get().checkpoint();
        set({ nodes: [...get().nodes, card] });
        return;
      }
      // A card for a board that isn't open (Quick capture into the Inbox): written straight to storage.
      await db.withBoards(async () => {
        const content = await db.loadBoard(boardId);
        content.nodes = [...content.nodes, card];
        await db.saveBoard(boardId, content);
        touchBoard(boardId);
      });
    },

    insertCards: (nodes, edges) => {
      if (!editable() || !nodes.length) return;
      get().checkpoint();
      set({
        nodes: [
          ...get().nodes.map((n) => (n.selected ? { ...n, selected: false } : n)),
          ...nodes.map((n) => ({ ...n, selected: !n.hidden })),
        ],
        edges: [...get().edges, ...edges],
        focusId: SELECTION,
      });
    },

    ensureInbox: async () => {
      const existing = get().boards.find((b) => b.inbox);
      if (existing) return existing.id;
      const id = await get().createBoard({ name: 'Inbox', parentId: null, icon: '📥' });
      const boards = get().boards.map((b) => (b.id === id ? { ...b, inbox: true } : b));
      set({ boards });
      await db.saveIndex(boards);
      return id;
    },

    focusCard: async (boardId, cardId) => {
      if (boardId !== get().currentId) await get().openBoard(boardId);
      // A card inside a folded section: unfold it first.
      const holders = cardId ? sectionsHolding(get().nodes, cardId) : [];
      if (holders.length) {
        get().toggleSections(holders, true);
        await new Promise((r) => setTimeout(r, 250));
      }
      set({ focusId: cardId, panel: null });
    },

    toggleSections: (ids, open) => {
      // Finish a fold that is still animating before starting another.
      if (fxTimer) {
        clearTimeout(fxTimer);
        fxTimer = undefined;
        set({ nodes: applyHidden(get().nodes), fx: {} });
      }
      const frames = get().nodes.filter((n) => ids.includes(n.id) && n.type === 'frame');
      const unfold = open ?? frames.some((f) => f.data.collapsed);
      const targets = frames.filter((f) => !!f.data.collapsed === unfold);
      if (!targets.length) return;
      if (editable()) get().checkpoint();
      const still = reducedMotion();
      const fx: Record<string, SectionFx> = {};
      let nodes = get().nodes;

      // Cards travel a little toward the section's header when folding, and back out when unfolding.
      const toward = (frame: CardNode, n: CardNode) => ({
        tx: clamp((frame.position.x + 60 - n.position.x) * 0.22, 140),
        ty: clamp((frame.position.y + 30 - n.position.y) * 0.22, 140),
      });

      if (!unfold) {
        for (const f of targets) {
          nodes = collapseFrame(nodes, f.id);
          const members = new Set(nodes.find((n) => n.id === f.id)!.data.members ?? []);
          // Farthest cards leave first, so everything arrives at the header together.
          const moving = nodes
            .filter((n) => members.has(n.id) && !n.hidden)
            .map((n) => ({ n, dist: Math.hypot(n.position.x - f.position.x, n.position.y - f.position.y) }))
            .sort((a, b) => b.dist - a.dist);
          moving.forEach(({ n }, i) => (fx[n.id] = { k: 'out', d: Math.min(i * 16, 120), ...toward(f, n) }));
          fx[f.id] = { k: 'grow', d: 0, tx: 0, ty: 0 };
        }
        set({ nodes, fx: still ? {} : fx });
        const hide = () => {
          fxTimer = undefined;
          set({ nodes: applyHidden(get().nodes), fx: {} });
        };
        if (still) hide();
        // Count from the first painted frame, so a slow render doesn't cut the animation short.
        else fxTimer = setTimeout(() => requestAnimationFrame(() => (fxTimer = setTimeout(hide, FOLD_MS))), 0);
        return;
      }

      const before = new Set(nodes.filter((n) => n.hidden).map((n) => n.id));
      for (const f of targets) nodes = expandFrame(nodes, f.id);
      nodes = applyHidden(nodes);
      for (const f of targets) {
        // Unfold in reading order: top-left first.
        const members = new Set(f.data.members ?? []);
        nodes
          .filter((n) => members.has(n.id) && before.has(n.id) && !n.hidden)
          .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
          .forEach((n, i) => (fx[n.id] = { k: 'in', d: 60 + Math.min(i * 30, 320), ...toward(f, n) }));
        fx[f.id] = { k: 'grow', d: 0, tx: 0, ty: 0 };
      }
      set({ nodes, fx: still ? {} : fx });
      if (!still)
        fxTimer = setTimeout(() => {
          fxTimer = undefined;
          set({ fx: {} });
        }, UNFOLD_MS);
    },

    setAllSections: (open) => {
      const nodes = get().nodes;
      const frames = nodes.filter((n) => n.type === 'frame');
      if (open)
        return get().toggleSections(
          frames.filter((f) => f.data.collapsed).map((f) => f.id),
          true,
        );
      // Fold only the outermost open sections; inner ones travel inside them.
      const inner = new Set(frames.flatMap((f) => (f.hidden ? [] : sectionMembers(f, nodes))));
      get().toggleSections(
        frames.filter((f) => !f.data.collapsed && !f.hidden && !inner.has(f.id)).map((f) => f.id),
        false,
      );
    },
  };
});

// ---------- Persistence ----------

/** A new edit time for a board: always a different (later) value than it had, so the edit is never mistaken for synced. */
export const editedAt = (b: BoardMeta) => Math.max(Date.now(), b.updatedAt + 1);

/** Mark a board edited (so it syncs) after changing it directly in IndexedDB. */
function touchBoard(id: string) {
  const boards = useStore.getState().boards.map((b) => (b.id === id ? { ...b, updatedAt: editedAt(b) } : b));
  useStore.setState({ boards });
  db.saveIndex(boards);
}

const cleanNodes = (nodes: CardNode[]) => nodes.map(({ selected, dragging, resizing, ...n }) => n as CardNode);
const cleanEdges = (edges: CardEdge[]) => edges.map(({ selected, ...e }) => e);
// Measured sizes differ slightly between devices, so they don't count as edits.
const contentKey = (nodes: CardNode[], edges: CardEdge[]) =>
  JSON.stringify([cleanNodes(nodes).map(({ measured, ...n }) => n), cleanEdges(edges)]);
const lastSaved = new Map<string, string>();
const markSaved = (id: string, nodes: CardNode[], edges: CardEdge[]) => lastSaved.set(id, contentKey(nodes, edges));

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Whether the given board has edits that haven't been written to IndexedDB yet. */
export const hasPendingSave = (id: string) => saveTimers.has(id);

/** Write the open board to IndexedDB; a real content change marks it edited (so it syncs). */
async function saveNow(id: string) {
  clearTimeout(saveTimers.get(id));
  saveTimers.delete(id);
  const { nodes, edges, viewport, currentId: open } = useStore.getState();
  if (open !== id) return;
  const clean = { nodes: cleanNodes(nodes), edges: cleanEdges(edges) };
  await db.saveBoard(id, { ...clean, viewport });
  // Only real content changes (not selection or panning) count as an edit.
  const json = contentKey(nodes, edges);
  if (lastSaved.get(id) === json) return;
  lastSaved.set(id, json);
  const boards = useStore.getState().boards.map((b) => (b.id === id ? { ...b, updatedAt: editedAt(b) } : b));
  useStore.setState({ boards });
  await db.saveIndex(boards);
}

/** Save edits still waiting for their debounce now (before syncing, or when the app goes away). */
export async function flushSave() {
  await Promise.all([...saveTimers.keys()].map(saveNow));
}

useStore.subscribe((s, prev) => {
  if (s.currentId !== prev.currentId) return markSaved(s.currentId, s.nodes, s.edges);
  if (!s.ready || !s.currentId || s.readOnly) return;
  if (s.nodes === prev.nodes && s.edges === prev.edges && s.viewport === prev.viewport) return;
  const { currentId } = s;
  clearTimeout(saveTimers.get(currentId));
  saveTimers.set(
    currentId,
    setTimeout(() => saveNow(currentId), 400),
  );
});

export const boardPath = (boards: BoardMeta[], id: string): BoardMeta[] => {
  const path: BoardMeta[] = [];
  let cur = boards.find((b) => b.id === id);
  while (cur) {
    path.unshift(cur);
    cur = cur.parentId ? boards.find((b) => b.id === cur!.parentId) : undefined;
  }
  return path;
};
