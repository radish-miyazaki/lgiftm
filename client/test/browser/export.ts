// 画像を開いて、書き出した GIF を保存するまでを、本物のブラウザで操作する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { type Browser, type BrowserType, chromium, firefox, type Page, webkit } from "playwright-core";
import { start } from "../../../server/test/server/build_output.ts";
import { write } from "../../src/client/gif/gif_writer.ts";

const PHONE = { width: 390, height: 844 };
const PC = { width: 1440, height: 900 };

const miniflare = start();
after(() => miniflare.dispose());
const { origin } = await miniflare.ready;

type File = { name: string; mimeType: string; buffer: Buffer };

// 左から右に明るくなり、コマごとに色が変わる 640x360 の画像
const DELAYS = [30, 5, 20];
const REDS = [60, 120, 180];
function* drawPictures() {
  for (const [index, delay] of DELAYS.entries()) {
    const pixels = new Uint8ClampedArray(640 * 360 * 4).fill(255);
    for (let i = 0; i < 640 * 360; i++) pixels.set([REDS[index]!, (i % 640) / 4, 90], i * 4);
    yield { pixels, delay };
  }
}
const gif: File = {
  name: "a.gif",
  mimeType: "image/gif",
  buffer: Buffer.concat([...write({ width: 640, height: 360, colors: 256 }, drawPictures())]),
};

// 上の半分が透明な 600x1200 の PNG
async function createPng(page: Page): Promise<File> {
  const url = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 600;
    canvas.height = 1200;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#3080c0";
    context.fillRect(0, 600, 600, 600);
    return canvas.toDataURL("image/png");
  });
  return { name: "b.png", mimeType: "image/png", buffer: Buffer.from(url.split(",")[1]!, "base64") };
}

async function openPage(browser: Browser, viewport: typeof PC, reducedMotion: "reduce" | "no-preference", path = "/") {
  const page = await browser.newPage({ viewport, reducedMotion });
  const problems: string[] = [];
  const requests: string[] = [];
  const report = (problem: string) => {
    // 先に時間切れで失敗しても、原因が分かるように表示する
    console.error(browser.browserType().name(), problem);
    problems.push(problem);
  };
  page.on("pageerror", (error) => report(error.message));
  // CSP の違反も、ここに出る。アイコンはまだないので、Firefox が自分で読みにいって止められた分は除く
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes(`${origin}/favicon.ico`)) report(message.text());
  });
  // blob: は、ブラウザの中だけで使う URL
  page.on("request", (request) => {
    if (!request.url().startsWith("blob:")) requests.push(`${request.method()} ${request.url()}`);
  });
  await page.goto(origin + path);
  await page.getByRole("button", { name: "GitHub でログイン" }).waitFor();
  return { page, problems, requests };
}

// 短い間しか出ない時刻も見落とさないように、画面の更新のたびに確かめる。CSP があるので、waitForFunction は使えない
const waitForTime = (page: Page, time: string) =>
  page.evaluate(
    (text) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (document.querySelector(".time")?.textContent === text) resolve();
          else requestAnimationFrame(check);
        };
        check();
      }),
    `${time} / 0.55`,
  );

// 縦と横に、スクロールできる長さ
const measureOverflow = (page: Page) =>
  page.evaluate(() => [
    document.documentElement.scrollWidth - innerWidth,
    document.documentElement.scrollHeight - innerHeight,
  ]);

const open = (page: Page, file: File) => page.getByLabel("画像を開く").setInputFiles(file);

async function exportGif(page: Page): Promise<Buffer> {
  await page.getByRole("button", { name: "書き出す" }).click();
  const link = page.getByRole("link", { name: "ダウンロード" });
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  assert.equal(download.suggestedFilename(), "lgtm.gif");
  return readFile(await download.path());
}

// プレビューと、ブラウザが読んだ GIF の 1 コマ目を比べる。CSP のない別のページで読む
async function compareWithPreview(browser: Browser, page: Page, exported: Buffer) {
  const preview = await page
    .locator("#preview")
    .evaluate((canvas) => (canvas instanceof HTMLCanvasElement ? canvas.toDataURL("image/png") : ""));
  const blank = await browser.newPage();
  const result = await blank.evaluate(
    async ([previewUrl, gifUrl]) => {
      const read = async (url: string) => {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, canvas.width, canvas.height);
      };
      const [a, b] = [await read(previewUrl), await read(gifUrl)];
      let largest = 0;
      let different = 0;
      let white = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        const [red, green, blue] = [0, 1, 2].map((channel) => Math.abs(a.data[i + channel]! - b.data[i + channel]!));
        const difference = Math.max(red!, green!, blue!);
        largest = Math.max(largest, difference);
        if (difference > 32) different++;
        if (b.data[i]! > 250 && b.data[i + 1]! > 250 && b.data[i + 2]! > 250) white++;
      }
      return {
        preview: `${a.width}x${a.height}`,
        gif: `${b.width}x${b.height}`,
        corner: [...b.data.subarray(0, 4)],
        largest,
        different,
        // 文字の中の白い画素
        white,
      };
    },
    [preview, `data:image/gif;base64,${exported.toString("base64")}`] as const,
  );
  await blank.close();
  return result;
}

// ブラウザが読んだ、コマごとの時間（1/100 秒）と、左上の画素の赤
async function readFrames(page: Page, exported: Buffer) {
  return page.evaluate(async (base64) => {
    const data = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
    const decoder = new ImageDecoder({ data, type: "image/gif" });
    await decoder.tracks.ready;
    const track = decoder.tracks.selectedTrack!;
    const context = new OffscreenCanvas(1, 1).getContext("2d")!;
    const delays: number[] = [];
    const reds: number[] = [];
    for (let frameIndex = 0; frameIndex < track.frameCount; frameIndex++) {
      const { image } = await decoder.decode({ frameIndex });
      delays.push(image.duration! / 10_000);
      context.drawImage(image, 0, 0);
      reds.push(context.getImageData(0, 0, 1, 1).data[0]!);
      image.close();
    }
    return { delays, reds, repeats: track.repetitionCount === Infinity };
  }, exported.toString("base64"));
}

function assertSame(result: Awaited<ReturnType<typeof compareWithPreview>>, size: string, message: string) {
  assert.deepEqual([result.preview, result.gif], [size, size]);
  assert.ok(result.different <= 20, `${message}: ${JSON.stringify(result)}`);
  assert.ok(result.white > 1_000, `${message}: ${JSON.stringify(result)}`);
}

for (const [type, viewports] of [
  [chromium, [PHONE, PC]],
  [webkit, [PHONE, PC]],
  [firefox, [PC]],
] satisfies [BrowserType, (typeof PC)[]][]) {
  describe(type.name(), () => {
    let browser: Browser;
    before(async () => {
      browser = await type.launch();
    });
    after(() => browser.close());

    for (const viewport of viewports) {
      const size = `${viewport.width}x${viewport.height}`;

      test(`GIF を開き、プレビューと同じ見た目の GIF を保存する: ${size}`, async () => {
        const { page, problems, requests } = await openPage(browser, viewport, "reduce");
        await page.getByText("ここにドロップしてください").waitFor();
        // ログインを押したことがなければ、API に聞かない
        assert.deepEqual(
          requests.filter((request) => request.includes("/api/")),
          [],
        );
        requests.length = 0;
        await open(page, gif);
        // 動きを減らす設定なので、最初のコマで止まっている
        await page.getByRole("button", { name: "再生" }).waitFor();
        await waitForTime(page, "0.00");
        const exported = await exportGif(page);
        assertSame(await compareWithPreview(browser, page, exported), "480x270", size);

        // 全部のコマを読めるのは、一部のブラウザだけ
        if (type === chromium) {
          const { delays, reds, repeats } = await readFrames(page, exported);
          assert.deepEqual([delays, repeats], [DELAYS, true]);
          assert.ok(
            reds.length === REDS.length && reds.every((red, index) => Math.abs(red - REDS[index]!) <= 16),
            reds.join(),
          );
        }
        // 開いて書き出す間に読むのは、Web Worker のファイルだけ
        const others = requests.filter((request) => !request.startsWith(`GET ${origin}/assets/image_worker-`));
        assert.deepEqual(others, []);
        assert.deepEqual(await measureOverflow(page), [0, 0]);
        assert.deepEqual(problems, []);
        await page.close();
      });

      test(`ログインできずに戻った理由を、1 回だけ出す: ${size}`, async () => {
        const { page, problems } = await openPage(browser, viewport, "reduce", "/?login=not-invited");
        const notice = page.getByText("招待された人だけが発行できます。");
        await notice.waitFor();
        assert.equal(page.url(), `${origin}/`);
        assert.deepEqual(await measureOverflow(page), [0, 0]);
        await page.reload();
        await page.getByRole("button", { name: "GitHub でログイン" }).waitFor();
        assert.equal(await notice.count(), 0);
        assert.deepEqual(problems, []);
        await page.close();
      });

      test(`ログインを押したことがあれば、開くたびに、ログインしているかを API に聞く: ${size}`, async () => {
        const { page, problems, requests } = await openPage(browser, viewport, "reduce");
        await page.evaluate(() => localStorage.setItem("login", "1"));
        for (let i = 0; i < 2; i++) {
          requests.length = 0;
          await page.reload();
          await page.getByRole("button", { name: "GitHub でログイン" }).waitFor();
          assert.deepEqual(
            requests.filter((request) => request.includes("/api/")),
            [`GET ${origin}/api/auth/session`],
          );
        }
        assert.deepEqual(problems, []);
        await page.close();
      });

      test(`透明な所のある静止画を、背景が黒い GIF にして保存する: ${size}`, async () => {
        const { page, problems } = await openPage(browser, viewport, "no-preference");
        await open(page, await createPng(page));
        const exported = await exportGif(page);
        const result = await compareWithPreview(browser, page, exported);
        assertSame(result, "240x480", size);
        assert.deepEqual(result.corner, [0, 0, 0, 255]);
        assert.deepEqual(problems, []);
        await page.close();
      });
    }

    test("狭い画面でも、「画像を開く」と「GitHub でログイン」を 1 行に並べる", async () => {
      const { page, problems } = await openPage(browser, PC, "reduce");
      for (const width of [320, 384, 385, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const picker = await page.locator(".picker").boundingBox();
        const login = await page.getByRole("button", { name: "GitHub でログイン", exact: true }).boundingBox();
        assert.ok(picker && login);
        assert.ok(picker.x >= 0 && picker.x + picker.width <= login.x && login.x + login.width <= width, String(width));
        assert.deepEqual([picker.height, login.height], [44, 44], String(width));
        assert.deepEqual(await measureOverflow(page), [0, 0], String(width));
      }
      assert.deepEqual(problems, []);
      await page.close();
    });

    test("GIF を再生し、止める", async () => {
      const { page, problems } = await openPage(browser, PC, "no-preference");
      await open(page, gif);
      for (const time of ["0.35", "0.00", "0.30"]) await waitForTime(page, time);
      await page.getByRole("button", { name: "停止" }).click();
      await page.getByRole("button", { name: "再生" }).waitFor();
      // 1 周より長く待っても、次のコマに進まない
      const changes = await page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            let count = 0;
            new MutationObserver(() => count++).observe(document.querySelector(".time")!, {
              characterData: true,
              childList: true,
              subtree: true,
            });
            setTimeout(() => resolve(count), 700);
          }),
      );
      assert.equal(changes, 0);
      assert.deepEqual(problems, []);
      await page.close();
    });
  });
}
