import { del, get, keys, set } from 'idb-keyval';
import { nanoid } from 'nanoid';
import { useEffect, useState } from 'react';
import { cloudConfigured, mediaPublicUrl } from './cloud';
import { embedUrl } from './share/embed';
import type { BoardContent, BoardMeta } from './types';

// The browser's IndexedDB is the primary store (works offline): board index, board
// contents and media blobs. The cloud sync listens to `dbEvents` and mirrors changes.

export const dbEvents = new EventTarget();
const emit = (type: string, id?: string) => dbEvents.dispatchEvent(new CustomEvent(type, { detail: id }));

export const loadIndex = async () => (await get<BoardMeta[]>('boards')) ?? [];
export const saveIndex = async (boards: BoardMeta[], silent = false) => {
  await set('boards', boards);
  if (!silent) emit('index');
};

export const loadBoard = async (id: string): Promise<BoardContent> =>
  (await get<BoardContent>(`board:${id}`)) ?? { nodes: [], edges: [] };
export const hasBoard = async (id: string) => (await get(`board:${id}`)) !== undefined;
export const saveBoard = (id: string, content: BoardContent) => set(`board:${id}`, content);

let boardLock: Promise<unknown> = Promise.resolve();
/**
 * Run a read-change-write of stored boards (a card added to a board that isn't open, a sync
 * download) without another one interleaving, so neither overwrites what the other just wrote.
 */
export function withBoards<T>(fn: () => Promise<T>): Promise<T> {
  const run = boardLock.then(fn, fn);
  boardLock = run.catch(() => {});
  return run;
}
export const deleteBoard = async (id: string, silent = false) => {
  await del(`board:${id}`);
  await del(`synced:${id}`);
  if (!silent) emit('delete', id);
};

/** The version of a board this device last agreed on with the cloud (the base for merging edits). */
export interface SyncedBoard {
  meta: BoardMeta;
  content: BoardContent;
}
export const loadSynced = (id: string) => get<SyncedBoard>(`synced:${id}`);
export const saveSynced = (id: string, value: SyncedBoard) => set(`synced:${id}`, value);

// Files are stored as raw bytes, not as Blob objects: iOS Safari loses the contents of Blobs kept
// in IndexedDB ("WebKitBlobResource error"), so a photo could neither show nor upload later.
interface StoredFile {
  type: string;
  bytes: ArrayBuffer;
}
const isStored = (v: unknown): v is StoredFile => !!v && typeof v === 'object' && (v as StoredFile).bytes instanceof ArrayBuffer;
const toStored = async (blob: Blob): Promise<StoredFile> => ({ type: blob.type, bytes: await blob.arrayBuffer() });
const fromStored = (v: unknown): Blob | undefined =>
  isStored(v) ? new Blob([v.bytes], { type: v.type }) : v instanceof Blob ? v : undefined;

export async function saveMedia(file: Blob): Promise<string> {
  const id = nanoid(21);
  await set(`media:${id}`, await toStored(file));
  emit('media', id);
  return id;
}

/** A file kept on this device. Older copies saved as Blobs are converted the first time they're read. */
export async function getMediaBlob(id: string): Promise<Blob | undefined> {
  const value = await get(`media:${id}`);
  if (!(value instanceof Blob)) return fromStored(value);
  try {
    const stored = { type: value.type, bytes: await value.arrayBuffer() };
    await set(`media:${id}`, stored).catch(() => {});
    return fromStored(stored);
  } catch {
    return undefined; // the browser lost its contents; the cloud copy is used if there is one
  }
}
export const mediaKeys = async () =>
  (await keys())
    .map(String)
    .filter((k) => k.startsWith('media:'))
    .map((k) => k.slice(6));

const urlCache = new Map<string, string>();

export async function getMediaUrl(id: string): Promise<string | null> {
  const cached = urlCache.get(id);
  if (cached) return cached;
  const blob = await getMediaBlob(id);
  // Not on this device (added elsewhere or in a shared board): use the cloud copy.
  if (!blob) return cloudConfigured ? mediaPublicUrl(id) : null;
  const url = URL.createObjectURL(blob);
  urlCache.set(id, url);
  return url;
}

export function useMediaUrl(mediaId?: string, url?: string) {
  const [src, setSrc] = useState<string | null>(url ?? (mediaId ? (urlCache.get(mediaId) ?? null) : null));
  useEffect(() => {
    if (url) return setSrc(url);
    if (!mediaId) return setSrc(null);
    let alive = true;
    getMediaUrl(mediaId).then((u) => alive && setSrc(u));
    return () => {
      alive = false;
    };
  }, [mediaId, url]);
  return src;
}

// ---------- Image previews ----------
// Cards show a downscaled copy of each photo. A 12-megapixel phone photo takes ~48 MB of memory
// once decoded; a few of those on a board are enough for a phone's browser to crash while panning.

const PREVIEW_MAX = 1400;
/** Small thumbnails, for cards seen from far away (a whole big board on a phone). */
export const TINY = 320;
const previewCache = new Map<string, string>();
const previewJobs = new Map<string, Promise<string | null>>();
let previewQueue: Promise<unknown> = Promise.resolve();

async function downscale(blob: Blob, max: number): Promise<Blob | null> {
  // Memory goes by pixels, not file size: a 150 KB JPEG can still be 1920 px wide.
  if (!blob.type.startsWith('image/') || /gif|svg/.test(blob.type) || (max > TINY && blob.size < 15_000)) return null;
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    if (scale === 1 && (max <= TINY || blob.size < 1_500_000)) return null;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const type =
      max <= TINY ? 'image/jpeg' : blob.type === 'image/png' || blob.type === 'image/webp' ? 'image/png' : 'image/jpeg';
    const out = await new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.85));
    canvas.width = canvas.height = 0; // free the bitmap right away (Safari keeps it otherwise)
    return out && out.size < blob.size ? out : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const thumbKey = (id: string, max: number) => (max === PREVIEW_MAX ? `thumb:${id}` : `thumb${max}:${id}`);

async function makePreview(id: string, max: number): Promise<string | null> {
  const saved = await get(thumbKey(id, max));
  if (saved === 'original') return getMediaUrl(id);
  const thumb = fromStored(saved);
  if (thumb) return URL.createObjectURL(thumb);
  let blob = await getMediaBlob(id);
  if (!blob && cloudConfigured) {
    const res = await fetch(mediaPublicUrl(id)).catch(() => null);
    if (res?.ok) blob = await res.blob();
  }
  // Not here and not in the cloud (yet): the device it was added on may still be uploading it.
  if (!blob) return null;
  // One at a time, so several big photos are never decoded at once.
  const job = previewQueue.then(() => downscale(blob!, max));
  previewQueue = job;
  const small = await job;
  await set(thumbKey(id, max), small ? await toStored(small) : 'original').catch(() => {});
  return small ? URL.createObjectURL(small) : getMediaUrl(id);
}

/** URL of a light copy of an image, for showing it on a card (the original is used full screen). */
export async function getPreviewUrl(id: string, max = PREVIEW_MAX): Promise<string | null> {
  const key = `${max}:${id}`;
  const cached = previewCache.get(key);
  if (cached) return cached;
  let job = previewJobs.get(key);
  if (!job) {
    job = makePreview(id, max).then((u) => {
      if (u) previewCache.set(key, u);
      previewJobs.delete(key);
      return u;
    });
    previewJobs.set(key, job);
  }
  return job;
}

/**
 * Preview of an image for a card. `missing` is true while the file is on neither this device nor
 * the cloud (e.g. the phone it was added on hasn't uploaded it yet); it keeps checking until it arrives.
 */
export function usePreviewUrl(mediaId?: string, url?: string, max = PREVIEW_MAX) {
  return usePreview(mediaId, url, max).src;
}

export function usePreview(mediaId?: string, url?: string, max = PREVIEW_MAX) {
  const [src, setSrc] = useState<string | null>(url ?? (mediaId ? (previewCache.get(`${max}:${mediaId}`) ?? null) : null));
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    setMissing(false);
    if (url) return setSrc(url);
    if (!mediaId) return setSrc(null);
    let alive = true;
    let timer = 0;
    let wait = 4000;
    const load = () =>
      getPreviewUrl(mediaId, max).then((u) => {
        if (!alive) return;
        setSrc(u);
        setMissing(!u);
        if (!u) {
          timer = window.setTimeout(load, wait);
          wait = Math.min(wait * 1.6, 60_000);
        }
      });
    load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [mediaId, url, max]);
  return { src, missing };
}

const blobToDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });

export async function exportWorkspace(): Promise<Blob> {
  const all = await keys();
  const data: Record<string, unknown> = {};
  for (const k of all) {
    const key = String(k);
    if (key.startsWith('thumb') || key.startsWith('synced:')) continue; // rebuilt on demand / per device
    const value = await get(key);
    const blob = key.startsWith('media:') ? fromStored(value) : undefined;
    data[key] = blob ? { __blob: await blobToDataUrl(blob) } : value;
  }
  return new Blob([JSON.stringify({ app: 'notebase', version: 1, data })], { type: 'application/json' });
}

export async function importWorkspace(file: File) {
  const parsed = JSON.parse(await file.text());
  if (parsed?.app !== 'notebase') throw new Error('Not a Notebase backup file');
  for (const [key, value] of Object.entries<any>(parsed.data)) {
    if (value && typeof value === 'object' && '__blob' in value) {
      await set(key, await toStored(await (await fetch(value.__blob)).blob()));
    } else {
      await set(key, value);
    }
  }
}

// --- URL helpers ---

export { embedUrl, youtubeId } from './share/embed';

export const isImageUrl = (url: string) => /\.(png|jpe?g|gif|webp|avif|svg)(\?.*)?$/i.test(url);
export const isVideoUrl = (url: string) => /\.(mp4|webm|mov|m4v)(\?.*)?$/i.test(url) || !!embedUrl(url);

export function hostname(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
