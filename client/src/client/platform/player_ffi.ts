import { type BitArray, BitArray$BitArray, type List, List$Empty, List$NonEmpty } from "../../gleam.mjs";
import { drawCaption } from "./caption.ts";
import {
  type OpenError$,
  OpenError$Broken,
  OpenError$TooManyFrames,
  OpenError$TooManyPixels,
  OpenError$TooNarrow,
  OpenError$TooSlow,
  OpenError$Unsupported,
  OpenError$WorkerFailed,
} from "./open_error.mjs";
import { createPlayer, type Reason } from "./player.ts";

export type PickedFile = File;

const ERRORS: Record<Reason, () => OpenError$> = {
  unsupported: OpenError$Unsupported,
  broken: OpenError$Broken,
  "too-many-pixels": OpenError$TooManyPixels,
  "too-many-frames": OpenError$TooManyFrames,
  "too-narrow": OpenError$TooNarrow,
};

const player = createPlayer({
  createWorker: () => new Worker(new URL("../image_worker.ts", import.meta.url), { type: "module" }),
  draw(picture) {
    const canvas = document.querySelector<HTMLCanvasElement>("#preview");
    if (!canvas) return;
    // 大きさを変えると、前の絵は消える
    canvas.width = picture.width;
    canvas.height = picture.height;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(picture, 0, 0);
    drawCaption(context, picture.width, picture.height);
  },
  now: () => performance.now(),
  schedule(callback, milliseconds) {
    const timer = setTimeout(callback, milliseconds);
    return () => clearTimeout(timer);
  },
});

// ファイルの選択とドロップを、画面の全体で受け取る
export function listen(onPick: (file: PickedFile) => undefined): undefined {
  document.addEventListener("change", ({ target }) => {
    if (!(target instanceof HTMLInputElement) || target.type !== "file") return;
    const file = target.files?.[0];
    // 同じファイルをもう一度選べるようにする
    target.value = "";
    if (file) onPick(file);
  });
  // 止めないと、ブラウザがファイルを開いて、画面が消える
  document.addEventListener("dragover", (event) => event.preventDefault());
  document.addEventListener("drop", (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (file) onPick(file);
  });
}

const toList = <T>(items: T[]) => items.reduceRight<List<T>>((rest, item) => List$NonEmpty(item, rest), List$Empty());

export function exportGif(
  delays: List<number>,
  onExported: (parts: List<BitArray>) => undefined,
  onFailed: () => undefined,
): undefined {
  player.exportGif([...delays], (parts) => {
    if (!parts) return onFailed();
    return onExported(toList(parts.map((part) => BitArray$BitArray(part))));
  });
}

export function cancelExporting(): undefined {
  player.cancelExporting();
}

export const fileName = (file: PickedFile): string => file.name;
export const fileSize = (file: PickedFile): number => file.size;

export const reducesMotion = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function open(
  file: PickedFile,
  onOpened: (delays: List<number>) => undefined,
  onFailed: (error: OpenError$) => undefined,
): undefined {
  player.open(file, (result) => {
    if (result.kind === "too-slow") return onFailed(OpenError$TooSlow());
    if (result.kind === "worker-failed") return onFailed(OpenError$WorkerFailed());
    if (result.kind === "failed") return onFailed(ERRORS[result.reason]());
    return onOpened(toList(result.delays));
  });
}

export function cancelOpening(): undefined {
  player.cancelOpening();
}

export function showFrame(index: number, wait: number, onShown: () => undefined, onFailed: () => undefined): undefined {
  player.showFrame(index, wait, (isShown) => (isShown ? onShown() : onFailed()));
}

export function cancelShowing(): undefined {
  player.cancelShowing();
}
