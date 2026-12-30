// 画像を開いて、書き出した GIF を保存するまでを、本物のブラウザで操作する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { type Browser, type BrowserType, chromium, firefox, type Locator, type Page, webkit } from "playwright-core";
import { start } from "../../../server/test/server/build_output.ts";
import * as login_failure from "../../build/dev/javascript/core/core/login_failure.mjs";
import * as publish_failure from "../../build/dev/javascript/core/core/publish_failure.mjs";
import * as account from "../../build/dev/javascript/client/client/account.mjs";
import { closed } from "../../build/dev/javascript/client/client/gallery.mjs";
import * as screen from "../../build/dev/javascript/client/client/page.mjs";
import * as open_error from "../../build/dev/javascript/client/client/platform/open_error.mjs";
import {
  ExportedGif$ExportedGif,
  PublishError$Refused,
  PublishError$RequestFailed,
  PublishError$RequestLimitReached,
} from "../../build/dev/javascript/client/client/publish.mjs";
import { Option$None, Option$Some } from "../../build/dev/javascript/gleam_stdlib/gleam/option.mjs";
import { to_string } from "../../build/dev/javascript/lustre/lustre/element.mjs";
import { write } from "../../src/client/gif/gif_writer.ts";
import { LIMITED, LIMITED_HTML } from "../client/request_limit.ts";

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
  // browser.newPage() で作ると、page.close() が、ページを離れる前の確認を出さずに閉じる
  const page = await (await browser.newContext({ viewport, reducedMotion })).newPage();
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

// ブラウザごとに許可の要り方が違うので、クリップボードに書く所だけを偽物にする。
// 返す関数で、コピーした文を順に受け取る。ボタンを押した処理の中でなければ、本物と同じように断る
async function replaceClipboard(page: Page, isAllowed = true): Promise<() => Promise<string[]>> {
  await page.evaluate((isAllowed) => {
    const copied: string[] = [];
    Object.assign(window, { copied });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        async writeText(text: string) {
          if (!isAllowed || !navigator.userActivation.isActive) throw new DOMException("", "NotAllowedError");
          copied.push(text);
        },
      },
    });
  }, isAllowed);
  return () => page.evaluate(() => Object(window).copied);
}

// 縦と横に、スクロールできる長さ
const measureOverflow = (page: Page) =>
  page.evaluate(() => [
    document.documentElement.scrollWidth - innerWidth,
    document.documentElement.scrollHeight - innerHeight,
  ]);

// 読み込み直した後の Web Worker への要求を見張る。書き出しを頼んだ回数を data-exports に入れ、
// data-held があれば、返事が来ないように、要求を渡さない
async function watchWorker(page: Page) {
  await page.addInitScript(() => {
    const { postMessage } = Worker.prototype;
    Worker.prototype.postMessage = function (this: Worker, message: unknown) {
      const { dataset } = document.documentElement;
      if (Object(message).kind === "export") dataset["exports"] = String(Number(dataset["exports"] ?? 0) + 1);
      if (dataset["held"] === undefined) postMessage.call(this, message);
    };
  });
  await page.reload();
}

// 離さずに何度も押すと、キーの自動の繰り返しになる。ログアウトの後に、ログインを押せるようになるまでの 1 秒より長く続ける
async function hold(page: Page, key: "Enter" | "Space") {
  for (const end = performance.now() + 1_500; performance.now() < end; await wait(30)) {
    await page.keyboard.down(key);
  }
  await page.keyboard.up(key);
}

const open = (page: Page, file: File) => page.getByLabel("画像を選択").setInputFiles(file);

// 全部の知らせと、ログインの状態ごとの画面の HTML
function createScreens(): string[] {
  const gif = (bytes: number, frames = 1) => ExportedGif$ExportedGif(new Blob(), "blob:a", bytes, frames, "a");
  const publishErrors = [
    PublishError$RequestFailed(),
    PublishError$RequestLimitReached(),
    ...[
      publish_failure.PublishFailure$InvalidRequest(),
      publish_failure.PublishFailure$NotLoggedIn(),
      publish_failure.PublishFailure$NotAllowed(),
      publish_failure.PublishFailure$TooLarge(),
      publish_failure.PublishFailure$DailyLimitReached(),
      publish_failure.PublishFailure$Stopped(),
      publish_failure.PublishFailure$Running(),
      publish_failure.PublishFailure$Failed(),
    ].map((failure) => PublishError$Refused(failure)),
  ];
  const name = "スクリーンショット 2026-12-29 10.30.45.png";
  const notices = [
    screen.Notice$Opening("a.gif"),
    screen.Notice$Opening(name),
    screen.Notice$FailedToOpen(name, open_error.OpenError$Unsupported()),
    ...[
      open_error.OpenError$Unsupported(),
      open_error.OpenError$Broken(),
      open_error.OpenError$TooManyBytes(),
      open_error.OpenError$TooManyPixels(),
      open_error.OpenError$TooManyFrames(),
      open_error.OpenError$TooNarrow(),
      open_error.OpenError$TooSlow(),
      open_error.OpenError$WorkerFailed(),
    ].map((error) => screen.Notice$FailedToOpen("a.gif", error)),
    screen.Notice$FailedToPlay(),
    screen.Notice$Exporting(),
    ...[gif(1), gif(5_000_001), gif(1, 301)].map((exported) => screen.Notice$Exported(exported)),
    screen.Notice$FailedToExport(),
    screen.Notice$Publishing(gif(1)),
    ...publishErrors.map((error) => screen.Notice$FailedToPublish(gif(1), error)),
    ...[screen.Copy$NotCopied(), screen.Copy$Copied(), screen.Copy$FailedToCopy()].map((copy) =>
      screen.Notice$Published(gif(1), `https://img-staging.lgiftm.app/i/${"a".repeat(26)}.gif`, copy),
    ),
    ...[
      login_failure.LoginFailure$Cancelled(),
      login_failure.LoginFailure$NotStarted(),
      login_failure.LoginFailure$Failed(),
      login_failure.LoginFailure$TooManyTries(),
      login_failure.LoginFailure$NotInvited(),
    ].map((failure) => screen.Notice$ReturnedWithoutLogin(failure)),
    ...[account.AccountError$RequestFailed(), account.AccountError$RequestLimitReached()].flatMap((error) => [
      screen.Notice$FailedToCheckLogin(error),
      screen.Notice$FailedToStartLogin(error),
      screen.Notice$FailedToLogOut(error),
    ]),
  ];
  // 名前が短いと、上の帯が画面からはみ出しても見つけられない
  const image = Option$Some(screen.Image$Still(`${"とても長い名前".repeat(10)} 2026-12-29.png`));
  return [
    ...notices.map((notice) => screen.Model$Model(image, Option$Some(notice), account.Account$LoggedIn(), closed)),
    ...[account.Account$LoggedOut(), account.Account$LoggedIn()].map((state) =>
      screen.Model$Model(Option$None(), Option$None(), state, closed),
    ),
  ].map((model) => to_string(screen.view(model)));
}

// 途中で折り返した言葉と、助詞などで始まる行と、画面からはみ出すか重なった部品を返す。screens を渡すと、その HTML を順に出して調べる。
// 文字を大きくすると、長い言葉は 1 行に入らないので、部品だけを調べる
const findBrokenLayouts = (page: Page, screens?: string[], findsBrokenWords = true) =>
  page.evaluate(
    ([screens, findsBrokenWords]) => {
      const problems: string[] = [];
      // Firefox は x と width を別々に丸めるので、足した right が 0.0001px ほどずれる。
      // 部品の位置は 1/60px か 1/64px の単位で決まるので、重なりとはみ出しは、この幅より必ず大きい
      const rounding = 0.01;
      for (const screen of screens ?? [undefined]) {
        if (screen !== undefined) document.querySelector("#app")!.innerHTML = screen;
        const texts = document.createTreeWalker(document.querySelector("#app")!, NodeFilter.SHOW_TEXT);
        while (findsBrokenWords && texts.nextNode()) {
          const { currentNode: node } = texts;
          // URL とファイル名と Markdown は、どこで折り返してもよい
          if (/\.(gif|png)\)?$/.test(node.nodeValue!)) continue;
          // 空白と wbr と、「 の前だけで折り返す。wbr の前後は、別のノードになっている
          for (const word of node.nodeValue!.matchAll(/「?[^ 「]+/g)) {
            const range = document.createRange();
            range.setStart(node, word.index);
            range.setEnd(node, word.index + word[0].length);
            const lines = [...range.getClientRects()];
            if (lines.some((line, index) => index > 0 && line.left < lines[index - 1]!.right - 1))
              problems.push(word[0]);
          }
        }
        for (const paragraph of findsBrokenWords ? document.querySelectorAll("p") : []) {
          const letters = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
          let bottom = Infinity;
          while (letters.nextNode()) {
            const { currentNode: node } = letters;
            for (const { 0: letter, index } of node.nodeValue!.matchAll(/./gu)) {
              const range = document.createRange();
              range.setStart(node, index);
              range.setEnd(node, index + letter.length);
              const box = range.getBoundingClientRect();
              if (box.width === 0) continue;
              if (box.top >= bottom && /[をのは、。」）]/.test(letter)) problems.push(node.nodeValue!.slice(index));
              bottom = box.bottom - 1;
            }
          }
        }
        for (const row of document.querySelectorAll(
          "#app, header.bar, .buttons, .notice, .actions, li, .tools, .uncopied, .confirmation, .choices",
        )) {
          const parts = [...row.querySelectorAll(":scope > :not(h1, dialog)")];
          const { bottom } = row.getBoundingClientRect();
          const boxes = parts.map((part) => part.getBoundingClientRect());
          for (const [index, box] of boxes.entries()) {
            const isOverlapped = boxes
              .slice(0, index)
              .some(
                (other) =>
                  other.left < box.right - rounding &&
                  box.left < other.right - rounding &&
                  other.top < box.bottom - rounding &&
                  box.top < other.bottom - rounding,
              );
            const isOutside = box.left < 0 || box.right > innerWidth + rounding || box.bottom > bottom + 1;
            if (box.width > 0 && (isOverlapped || isOutside)) {
              problems.push(parts[index]!.outerHTML);
            }
          }
        }
        // 確定の「削除」が、行の「削除」と縦に並ぶと、同じ所を 2 度押したときに、確認を読まずに削除することがある
        const confirm = document.querySelector(".delete")?.getBoundingClientRect();
        for (const button of confirm ? document.querySelectorAll('li button[aria-label$="を削除"]') : []) {
          const { left, right } = button.getBoundingClientRect();
          if (left < confirm!.right && confirm!.left < right) problems.push(button.outerHTML);
        }
        for (const box of document.querySelectorAll("html, .scroll")) {
          if (box.scrollWidth > box.clientWidth) problems.push(box.outerHTML);
        }
      }
      return problems;
    },
    [screens, findsBrokenWords] as const,
  );

// 並びが変わる幅の前後で、文字を 2 倍にして調べる
async function findBrokenLargeLayouts(page: Page, screens?: string[]): Promise<string[]> {
  const problems: string[] = [];
  const setFontSize = (size: string) => page.evaluate((size) => (document.documentElement.style.fontSize = size), size);
  await setFontSize("200%");
  for (const width of [320, 390, 640, 641, 700, 768]) {
    await page.setViewportSize({ width, height: 844 });
    problems.push(...(await findBrokenLayouts(page, screens, false)));
  }
  await setFontSize("");
  // ブラウザの設定で文字を 2 倍にすると、幅の条件の rem も 2 倍になり、幅が半分の画面と同じ並びになる
  for (const width of [160, 195]) {
    await page.setViewportSize({ width, height: 422 });
    problems.push(...(await findBrokenLayouts(page, screens, false)));
  }
  return problems;
}

async function exportGif(page: Page): Promise<Buffer> {
  await page.getByRole("button", { name: "GIF を作成" }).click();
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
        await page.getByText("ここにドロップ").waitFor();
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
        const notice = page.getByText("画像を公開できるのは、招待された人だけです");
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

    test("狭い画面でも、「画像を選択」と「GitHub でログイン」を 1 行に並べる", async () => {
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

    test("狭い画面でも、言葉の途中で折り返さず、行を助詞で始めず、ボタンを重ねない", async () => {
      const { page, problems } = await openPage(browser, PC, "reduce");
      const screens = createScreens();
      for (const width of [320, 360, 390, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        assert.deepEqual(await findBrokenLayouts(page, screens), [], String(width));
      }
      assert.deepEqual(await findBrokenLargeLayouts(page, screens), []);
      assert.deepEqual(problems, []);
      await page.close();
    });

    test("押した後の、押せない間も、フォーカスが外れず、もう一度押しても何も起きない", async () => {
      const { page } = await openPage(browser, PC, "reduce");
      const sent: string[] = [];
      let answer = Promise.withResolvers<void>();
      await page.route(/\/api\//, async (route) => {
        const request = `${route.request().method()} ${new URL(route.request().url()).pathname}`;
        if (request === "GET /api/auth/session") return route.fulfill({ json: { is_logged_in: true } });
        sent.push(request);
        await answer.promise;
        if (request === "POST /api/auth/logout") return route.fulfill({ status: 204 });
        if (request === "POST /api/auth/login") return route.fulfill({ status: 500 });
        return route.fulfill({ json: { url: `https://img-staging.lgiftm.app/i/${"a".repeat(26)}.gif` } });
      });
      // フォーカスのあるボタンの、名前と、押せるか
      const readFocused = () =>
        page.evaluate(() => {
          const button = document.activeElement;
          return [button?.textContent, button?.getAttribute("aria-disabled") !== "true"];
        });
      const waitForAnswer = async (request: string, label: string) => {
        await page.getByRole("button", { name: label, disabled: true }).waitFor();
        await page.keyboard.press("Enter");
        assert.deepEqual(await readFocused(), [label, false]);
        assert.deepEqual(sent.splice(0), [request]);
        answer.resolve();
        answer = Promise.withResolvers();
      };
      await page.evaluate(() => localStorage.setItem("login", "1"));
      await page.reload();

      await page.getByRole("button", { name: "ログアウト" }).press("Enter");
      await waitForAnswer("POST /api/auth/logout", "ログアウト");
      // 同じ所のボタンが「GitHub でログイン」に替わり、少したつと押せる
      const login = page.getByRole("button", { name: "GitHub でログイン" });
      await login.waitFor();
      assert.equal((await readFocused())[0], "GitHub でログイン");
      await page.getByRole("button", { name: "GitHub でログイン", disabled: false }).waitFor();
      await page.keyboard.press("Enter");
      await waitForAnswer("POST /api/auth/login", "GitHub でログイン");
      await page.getByText("ログインを開始できませんでした").waitFor();
      assert.deepEqual(await readFocused(), ["GitHub でログイン", true]);

      await page.evaluate(() => localStorage.setItem("login", "1"));
      await page.reload();
      await open(page, gif);
      await page.getByRole("button", { name: "GIF を作成" }).press("Enter");
      await page.getByRole("link", { name: "ダウンロード" }).waitFor();
      assert.deepEqual(await readFocused(), ["GIF を作成", true]);
      await page.getByRole("button", { name: "公開する" }).press("Enter");
      await page.getByText("公開しています").waitFor();
      const [dialog] = await Promise.all([page.waitForEvent("dialog"), page.close({ runBeforeUnload: true })]);
      assert.equal(dialog.type(), "beforeunload");
      await dialog.dismiss();
      await waitForAnswer("POST /api/images", "公開する");
      await page.getByText("公開しました").waitFor();
      // 同じ所のボタンが、次に使うものに替わる
      assert.deepEqual(await readFocused(), ["Markdown をコピー".replace(" ", "\u{a0}"), true]);
      // 遅れて届いた要求もない
      assert.deepEqual(sent, []);
      await page.close();
    });

    test("キーを押し続けても、1 回だけ押したことにする", async () => {
      const { page } = await openPage(browser, PC, "reduce");
      await watchWorker(page);
      const sent: string[] = [];
      const statuses: number[] = [];
      await page.route(/\/api\//, (route) => {
        const request = `${route.request().method()} ${new URL(route.request().url()).pathname}`;
        if (request === "GET /api/auth/session") return route.fulfill({ json: { is_logged_in: true } });
        sent.push(request);
        const status = statuses.shift() ?? 500;
        if (status === 204) return route.fulfill({ status });
        return route.fulfill({ status, json: { url: `https://img-staging.lgiftm.app/i/${"a".repeat(26)}.gif` } });
      });
      const holdOn = async (label: string, ...answers: number[]) => {
        statuses.push(...answers);
        await page.getByRole("button", { name: label, disabled: false }).focus();
        await hold(page, "Enter");
        return sent.splice(0);
      };
      await page.evaluate(() => localStorage.setItem("login", "1"));
      await page.reload();
      assert.deepEqual(await holdOn("ログアウト", 500), ["POST /api/auth/logout"]);
      // Space は、離したときに 1 回だけ押したことになる
      await page.getByRole("button", { name: "ログアウト" }).focus();
      const answered = page.waitForResponse("**/api/auth/logout");
      await hold(page, "Space");
      await answered;
      await page.getByRole("button", { name: "ログアウト", disabled: false }).waitFor();
      assert.deepEqual(sent.splice(0), ["POST /api/auth/logout"]);
      // 1 秒たつと、同じ所の「GitHub でログイン」を押せるようになる
      assert.deepEqual(await holdOn("ログアウト", 204), ["POST /api/auth/logout"]);
      assert.deepEqual(await holdOn("GitHub でログイン", 500), ["POST /api/auth/login"]);

      await page.evaluate(() => localStorage.setItem("login", "1"));
      await page.reload();
      const readCopied = await replaceClipboard(page);
      await open(page, gif);
      await holdOn("GIF を作成");
      await page.getByRole("link", { name: "ダウンロード" }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.dataset["exports"]), "1");
      assert.deepEqual(await holdOn("公開する", 500), ["POST /api/images"]);
      // 同じ所のボタンが、「Markdown をコピー」に替わる
      assert.deepEqual(await holdOn("公開する", 200), ["POST /api/images"]);
      await page.getByText("公開しました").waitFor();
      assert.deepEqual(await readCopied(), []);
      await page.close();
    });

    test("中止すると、始めるときに押したものへフォーカスが移り、ほかの所にあれば動かない", async () => {
      const { page } = await openPage(browser, PC, "reduce");
      await watchWorker(page);
      let choosers = 0;
      page.on("filechooser", () => choosers++);
      await open(page, gif);
      const exportButton = page.getByRole("button", { name: "GIF を作成" });
      await exportButton.waitFor();
      await page.evaluate(() => (document.documentElement.dataset["held"] = ""));
      const cancelButton = page.getByRole("button", { name: "中止" });
      const readFocused = async () => {
        await cancelButton.waitFor({ state: "detached" });
        // フォーカスを移すのは、画面を替えた後、描く前
        return page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => resolve(document.activeElement?.id))),
        );
      };
      for (const [start, target, other] of [
        [() => exportButton.press("Enter"), "export", "picker"],
        [() => open(page, gif), "picker", "export"],
      ] as const) {
        await start();
        await cancelButton.focus();
        // 押し続けても、移った先を押さない
        await hold(page, "Enter");
        assert.equal(await readFocused(), target);

        await start();
        await cancelButton.evaluate((button: HTMLElement, id) => {
          document.getElementById(id)?.focus();
          button.click();
        }, other);
        assert.equal(await readFocused(), other);
      }
      assert.equal(choosers, 0);
      await page.close();
    });

    // 本物の API は GitHub でのログインが要るので、応答だけを偽物にする
    test("書き出した GIF を発行し、画像へのリンクを出す", async () => {
      const { page, problems } = await openPage(browser, PC, "reduce");
      const url = `https://img-staging.lgiftm.app/i/${"a".repeat(26)}.gif`;
      const answers = [
        { status: 200, json: { url } },
        { status: 401, json: { error: "not-logged-in" } },
      ];
      const sent: string[] = [];
      const session = Promise.withResolvers<void>();
      await page.route("**/api/auth/session", async (route) => {
        await session.promise;
        return route.fulfill({ json: { is_logged_in: true } });
      });
      await page.route("**/api/images?*", (route) => {
        const request = route.request();
        const { pathname, searchParams } = new URL(request.url());
        sent.push(
          [request.method(), pathname, searchParams.get("phrase"), request.headers()["content-type"]].join(" "),
        );
        return route.fulfill(answers.shift()!);
      });
      await page.evaluate(() => localStorage.setItem("login", "1"));
      await page.reload();
      await open(page, gif);

      const widths = [320, 390, 640, 641, 1440];
      const publish = page.getByRole("button", { name: "公開する" });
      // 文もボタンも画面の中に収まり、ボタンが 1 行に並ぶ。「ダウンロード」の場所を返す
      const checkLayout = async (hasPublish: boolean) => {
        const places = [];
        for (const width of widths) {
          await page.setViewportSize({ width, height: 844 });
          assert.deepEqual(await measureOverflow(page), [0, 0], String(width));
          const text = await page.locator(".message").boundingBox();
          const download = await page.getByRole("link", { name: "ダウンロード" }).boundingBox();
          assert.ok(text && download);
          assert.ok(text.x >= 0 && text.x + text.width <= width, String(width));
          assert.ok(download.x >= 0 && download.x + download.width <= width, String(width));
          assert.equal(download.height, 44, String(width));
          places.push(download);
          assert.equal(await publish.count(), hasPublish ? 1 : 0);
          if (!hasPublish) continue;
          const button = await publish.boundingBox();
          assert.ok(button);
          assert.ok(button.x >= 0 && button.x + button.width <= download.x, String(width));
          assert.deepEqual([button.height, button.y], [44, download.y], String(width));
        }
        return places;
      };
      // 書き出しは短い時間で終わるので、「中止」が出たときに、ページの中で場所を測る
      const measureCancel = () =>
        page.evaluate(
          () =>
            new Promise<number>((resolve) => {
              const notice = document.querySelector(".notice")!;
              new MutationObserver((_, observer) => {
                const button = notice.querySelector("button");
                if (button?.textContent !== "中止") return;
                observer.disconnect();
                resolve(button.getBoundingClientRect().left);
              }).observe(notice, { characterData: true, childList: true, subtree: true });
              document.querySelector<HTMLButtonElement>(".export")!.click();
            }),
        );

      await page.getByRole("button", { name: "GIF を作成" }).click();
      await page.getByRole("link", { name: "ダウンロード" }).waitFor();
      // ログインの確認が書き出しの後に終わっても、「ダウンロード」の場所に「公開する」は出ない
      const places = await checkLayout(false);
      session.resolve();
      await publish.waitFor();
      assert.deepEqual(await checkLayout(true), places);
      // 「中止」を押すのが遅れても、「公開する」には当たらない
      for (const width of widths) {
        await page.setViewportSize({ width, height: 844 });
        const cancel = await measureCancel();
        await publish.waitFor();
        const button = await publish.boundingBox();
        assert.ok(button && button.x + button.width <= cancel, String(width));
      }
      await publish.click();
      const link = page.getByRole("link", { name: "公開した画像へのリンク" });
      await link.waitFor();
      await checkLayout(false);
      // URL は長いので出さず、狭い画面でも 1 行に収める
      assert.equal(await page.locator(".message").innerText(), "公開しました: リンク");
      for (const width of widths) {
        await page.setViewportSize({ width, height: 844 });
        const [title, label] = await page.locator(".message p").evaluate((paragraph) =>
          [paragraph.firstChild!, paragraph.querySelector("a")!.firstChild!].map((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            // 「:」の後ろの空白は、位置に入れない
            range.setEnd(node, node.textContent!.trimEnd().length);
            const { right, left, top, bottom } = range.getBoundingClientRect();
            return { right, left, middle: (top + bottom) / 2 };
          }),
        );
        assert.ok(title && label);
        // 空白の幅は書体で違い、文字の大きさの半分になるものがある
        const gap = label.left - title.right;
        assert.ok(Math.abs(title.middle - label.middle) < 1 && gap > 0 && gap < 10, `${width}: ${gap}`);
        const box = await link.boundingBox();
        assert.ok(box && box.width >= 44 && box.height === 44, String(width));
        // フォーカスの枠は、この範囲の内側に出る。1px は、書体による空白の幅の差
        assert.ok(box.x >= title.right - 1, `${width}: ${box.x} ${title.right}`);
      }
      // 新しいタブで開き、編集の画面は残る
      await page.context().route(url, (route) => route.fulfill({ contentType: "text/plain", body: "" }));
      const [tab] = await Promise.all([page.waitForEvent("popup"), link.click()]);
      await tab.waitForURL(url);
      assert.equal(await tab.evaluate(() => window.opener), null);
      await tab.close();
      const copied = await replaceClipboard(page);
      await page.getByRole("button", { name: /^Markdown\sをコピー$/ }).press("Enter");
      await page.getByText("Markdown をコピーしました".replace(" ", "\u{a0}")).waitFor();
      const markdown = `![LGTM](${url})`;
      assert.deepEqual(await copied(), [markdown]);
      // コピーできないときに出す Markdown は、1 回押すと、前の文や空白を入れずに選ばれる
      await replaceClipboard(page, false);
      await page.getByRole("button", { name: /^Markdown\sをコピー$/ }).press("Enter");
      await page.getByText(markdown, { exact: true }).click();
      assert.equal(await page.evaluate(() => String(getSelection())), markdown);
      assert.deepEqual(problems, []);

      // 断られると、ブラウザもコンソールに書くので、ここからは problems を見ない
      await page.getByRole("button", { name: "GIF を作成" }).click();
      await publish.click();
      await page.getByText("ログインの有効期限が切れています").waitFor();
      // 補足は、1 行目より小さい、灰色の字にする
      assert.deepEqual(
        await page.locator(".message p").evaluateAll((lines) =>
          lines.map((line) => {
            const { color, fontSize } = getComputedStyle(line);
            return [color, fontSize];
          }),
        ),
        [
          ["rgb(255, 157, 138)", "16px"],
          ["rgb(168, 168, 168)", "14px"],
        ],
      );
      await checkLayout(true);
      assert.deepEqual(sent, Array(2).fill("POST /api/images lgtm image/gif"));
      await page.close();
    });

    // 本物の画像のホスト名は外から開けないので、応答だけを偽物にする
    async function openGallery(reducedMotion: "reduce" | "no-preference") {
      const { page, problems } = await openPage(browser, PC, reducedMotion);
      const toId = (index: number) => String(index).padStart(26, "0");
      // 10 枚と 1 枚に分け、2 枚目は停止中にする
      const images = Array.from({ length: 11 }, (_, index) => ({
        id: toId(index),
        url: `https://img-staging.lgiftm.app/i/${toId(index)}.gif`,
        phrase: "looks-good",
        published_at: 1_800_000_000 - index,
        is_stopped: index === 1,
      }));
      const pages = new Map([
        [null, { images: images.slice(0, 10), next: "a.b" }],
        ["a.b", { images: images.slice(10), next: null }],
      ]);
      const loaded: string[] = [];
      await page.route("**/api/auth/session", (route) => route.fulfill({ json: { is_logged_in: true } }));
      await page.route(/\/api\/images(\?|$)/, (route) =>
        route.fulfill({ json: pages.get(new URL(route.request().url()).searchParams.get("after")) }),
      );
      await page.route("https://img-staging.lgiftm.app/**", (route) => {
        loaded.push(route.request().url());
        return route.fulfill({ contentType: "image/gif", body: gif.buffer });
      });
      await page.evaluate(() => localStorage.setItem("login", "1"));
      await page.reload();
      return { page, problems, loaded, images };
    }

    test("公開した画像の一覧を、キーボードで開いて続きを読み、閉じると元のボタンに戻る", async () => {
      const { page, problems, loaded, images } = await openGallery("no-preference");
      await open(page, gif);
      const opener = page.locator("#app > header").getByRole("button", { name: "公開した画像" });
      await opener.press("Enter");
      const rows = page.locator("dialog li");
      await rows.nth(9).waitFor();
      const isFocused = (locator: Locator) => locator.evaluate((element) => element === document.activeElement);
      // Enter キーを押し続けても閉じないように、「閉じる」でなく一覧に移る
      const list = page.locator("#gallery-list");
      assert.equal(await isFocused(list), true);
      // 画像の隣に出すのは、日時だけ
      assert.match(await rows.first().locator(".about").innerText(), /^\d+\/\d+\/\d+ \d+:\d+$/);
      const more = page.getByRole("button", { name: "もっと見る" });
      await more.press("Enter");
      await rows.nth(10).waitFor();
      assert.equal(await more.count(), 0);
      // 押したボタンが消えても、キーボードでスクロールできる
      assert.equal(await isFocused(list), true);

      // 画面に入ると画像を読み込む。停止中の画像は読み込まない
      await rows.nth(10).scrollIntoViewIfNeeded();
      await rows
        .nth(10)
        .locator("img")
        .evaluate(async (image) => {
          if (image instanceof HTMLImageElement) await image.decode();
        });
      assert.ok(loaded.includes(images[10]!.url));
      assert.ok(!loaded.includes(images[1]!.url));
      assert.equal(await rows.nth(1).getByText("停止中").count(), 1);

      for (const width of [320, 390, 640, 641, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        assert.deepEqual(await findBrokenLayouts(page), [], String(width));
        assert.deepEqual(await measureOverflow(page), [0, 0], String(width));
      }
      assert.deepEqual(await findBrokenLargeLayouts(page), []);

      assert.equal(await isFocused(opener), false);
      await page.keyboard.press("Escape");
      await rows.first().waitFor({ state: "detached" });
      assert.equal(await isFocused(opener), true);
      // 閉じた後も、もう一度開いて、初めから読める
      await opener.press("Enter");
      await rows.nth(9).waitFor();
      assert.equal(await rows.count(), 10);
      await page.getByRole("button", { name: "閉じる" }).press("Enter");
      await rows.first().waitFor({ state: "detached" });
      assert.equal(await isFocused(opener), true);
      // 開いていた画像と、書き出しのボタンは、そのまま残る
      await page.getByRole("button", { name: "GIF を作成" }).waitFor();
      assert.deepEqual(problems, []);
      await page.close();
    });

    test("一覧を読み込めなくても、キーボードだけで読み直し、画像を読み込めなければ知らせる", async () => {
      const { page, images } = await openGallery("no-preference");
      const answers = [{ status: 500 }, { json: { images: images.slice(0, 10), next: "a.b" } }];
      await page.route(images[0]!.url, (route) => route.fulfill({ status: 404 }));
      await page.route(/\/api\/images$/, (route) => route.fulfill(answers.shift()!));
      await page.getByRole("button", { name: "公開した画像" }).press("Enter");
      await page.getByRole("button", { name: "もう一度読み込む" }).press("Enter");
      await page.locator("dialog li").getByText("表示できません").waitFor();
      // 「もっと見る」が画面の外に出るので、フォーカスは一覧に移る
      await page.getByRole("button", { name: "もっと見る" }).waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.id), "gallery-list");
      await page.close();
    });

    test("確認してから画像を削除し、フォーカスを、やめると元のボタンに、削除すると結果の文に移す", async () => {
      const { page, problems, images } = await openGallery("no-preference");
      const sent: string[] = [];
      const answered = Promise.withResolvers<void>();
      await page.route("**/api/images/*", async (route) => {
        sent.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
        await answered.promise;
        return route.fulfill({ status: 204 });
      });
      const checkLayout = async () => {
        for (const width of [320, 390, 640, 641, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          assert.deepEqual(await findBrokenLayouts(page), [], String(width));
        }
        assert.deepEqual(await findBrokenLargeLayouts(page), []);
        await page.setViewportSize(PC);
      };
      await page.getByRole("button", { name: "公開した画像" }).press("Enter");
      const rows = page.locator("dialog li");
      await rows.nth(9).waitFor();
      const isFocused = (locator: Locator) => locator.evaluate((element) => element === document.activeElement);

      // 上の行の確認が閉じると、その分だけ、押した行の確認が、押した所に上がる
      const upper = rows.nth(4);
      await upper.getByRole("button", { name: /を削除$/ }).press("Enter");
      await upper.getByRole("button", { name: /の削除をキャンセル$/ }).waitFor();
      const lower = rows.nth(5);
      const lowerButton = lower.getByRole("button", { name: /を削除$/ });
      await lowerButton.evaluate((button) => button.scrollIntoView({ block: "center" }));
      const place = await lowerButton.boundingBox();
      assert.ok(place);
      const tap = () => page.mouse.click(place.x + place.width / 2, place.y + place.height / 2);
      await tap();
      const lowerCancel = lower.getByRole("button", { name: /の削除をキャンセル$/ });
      await lowerCancel.waitFor();
      // ダブルクリックの 2 回目では、何もしない。dblclick は、確認を描く前に 2 回とも押すので、分けて押す
      await page.mouse.down({ clickCount: 2 });
      await page.mouse.up({ clickCount: 2 });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await lowerCancel.count(), 1);
      // 指で押すと、2 回目も 1 と数えるブラウザがある。そのときは「キャンセル」に当たる
      await tap();
      await lowerCancel.waitFor({ state: "detached" });
      assert.deepEqual(sent, []);
      assert.equal(await rows.count(), 10);

      const button = rows.nth(2).getByRole("button", { name: / の Looks good を削除$/ });
      await button.press("Enter");
      const cancel = page.getByRole("button", { name: / の Looks good の削除をキャンセル$/ });
      await cancel.waitFor();
      assert.equal(await isFocused(cancel), true);
      // 同じ行に「削除」が 2 つ並ばない
      assert.equal(await button.count(), 0);
      await checkLayout();
      // 「キャンセル」にフォーカスがあるので、続けて Enter を押しても削除しない
      await page.keyboard.press("Enter");
      await cancel.waitFor({ state: "detached" });
      assert.equal(await isFocused(button), true);
      assert.deepEqual(sent, []);

      await page.keyboard.press("Enter");
      const confirm = page.getByRole("button", { name: / の Looks good の削除を確定$/ });
      await cancel.waitFor();
      // Safari は、設定によって Tab キーでボタンに移らない
      if (type !== webkit) {
        await page.keyboard.press("Shift+Tab");
        assert.equal(await isFocused(confirm), true);
      }
      // 次の行の画像を、消した後も作り直さないことを見る
      await rows
        .nth(3)
        .locator("img")
        .evaluate((image) => {
          Object.assign(window, { image });
        });
      await confirm.press("Enter");
      await page.getByText("削除しています").waitFor();
      // 待つ間も、フォーカスは押したボタンに残り、もう一度押しても送らない
      assert.equal(await isFocused(confirm), true);
      await checkLayout();
      await page.keyboard.press("Enter");
      answered.resolve();
      await page.getByText("削除しました").waitFor();
      assert.equal(await isFocused(page.locator("#delete-result")), true);
      assert.deepEqual(sent, [`DELETE /api/images/${images[2]!.id}`]);
      assert.equal(await rows.count(), 9);
      assert.equal(
        await rows
          .nth(2)
          .locator("img")
          .evaluate((image) => image === Object(window).image),
        true,
      );
      await page.getByText("9 枚を表示しています".replace(" ", "\u{a0}")).waitFor();
      await checkLayout();
      assert.deepEqual(problems, []);
      await page.close();
    });

    test("一覧から Markdown をコピーし、できなければ、選んでコピーできる文を出す", async () => {
      const { page, problems, images } = await openGallery("no-preference");
      const checkLayout = async () => {
        for (const width of [320, 390, 640, 641, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          assert.deepEqual(await findBrokenLayouts(page), [], String(width));
        }
        assert.deepEqual(await findBrokenLargeLayouts(page), []);
        await page.setViewportSize(PC);
      };
      await page.getByRole("button", { name: "公開した画像" }).press("Enter");
      const rows = page.locator("dialog li");
      await rows.nth(9).waitFor();
      const name = / の Looks good の Markdown をコピー$/;
      // 停止中の画像には出さない
      assert.equal(await rows.getByRole("button", { name }).count(), 9);
      assert.equal(await rows.nth(1).getByRole("button", { name }).count(), 0);

      const markdown = `![Looks good](${images[2]!.url})`;
      const copied = await replaceClipboard(page);
      const button = rows.nth(2).getByRole("button", { name });
      const box = async (locator: Locator) => {
        const found = await locator.boundingBox();
        assert.ok(found);
        return { ...found, right: found.x + found.width, bottom: found.y + found.height };
      };
      for (const [width, text] of [
        [320, "コピー"],
        [640, "コピー"],
        [641, "Markdown をコピー"],
      ] as const) {
        await page.setViewportSize({ width, height: 844 });
        assert.equal(await button.innerText(), text);
        // ボタンは同じ幅に広がることがあるので、中の文の右端を比べる
        const rights = await page.locator(".tools button").evaluateAll((buttons) =>
          buttons.map((button) => {
            const range = document.createRange();
            range.selectNodeContents(button);
            return range.getBoundingClientRect().right;
          }),
        );
        assert.ok(rights.length === 19 && Math.max(...rights) - Math.min(...rights) < 0.01, rights.join());
      }
      for (const width of [640, 641]) {
        await page.setViewportSize({ width, height: 844 });
        // 「削除」が消えても、その所に「コピー」を下げない
        const { y } = await box(button);
        await rows
          .nth(2)
          .getByRole("button", { name: /を削除$/ })
          .click();
        const cancel = rows.nth(2).getByRole("button", { name: /の削除をキャンセル$/ });
        await cancel.waitFor();
        const list = await box(page.locator(".scroll"));
        const picture = await box(rows.nth(2).locator(".picture"));
        assert.ok(list.y <= picture.y && Math.abs((await box(button)).y - Math.min(y, picture.y)) < 1);
        await cancel.click();
        await cancel.waitFor({ state: "detached" });
      }
      await page.setViewportSize(PC);
      await button.press("Enter");
      await rows.nth(2).getByText("コピーしました").waitFor();
      assert.deepEqual(await copied(), [markdown]);
      assert.equal(await button.evaluate((element) => element === document.activeElement), true);
      await checkLayout();

      await replaceClipboard(page, false);
      // 一覧の下の端で失敗しても、代わりの文が見える
      const list = await box(page.locator(".scroll"));
      const edge = rows.nth(6);
      await edge.evaluate((row) => row.scrollIntoView({ block: "end" }));
      const last = edge.getByRole("button", { name });
      await last.press("Enter");
      await edge.getByText("コピーできませんでした").waitFor();
      const uncopied = await box(edge.locator(".uncopied"));
      assert.ok(uncopied.y >= list.y && uncopied.bottom <= list.bottom + 1, JSON.stringify([uncopied, list]));
      assert.equal(await last.evaluate((element) => element === document.activeElement), true);
      // 文は行の幅いっぱいに出し、右端をボタンの文にそろえる
      const line = await box(edge.locator(".uncopied p").first());
      assert.ok(Math.abs(line.x - (await box(edge.locator(".picture"))).x) < 0.01);
      assert.ok(Math.abs(line.right - ((await box(last)).right - 8)) < 0.01);

      await button.press("Enter");
      await rows.nth(2).getByText("コピーできませんでした").waitFor();
      await rows.nth(2).getByText(markdown, { exact: true }).click();
      assert.equal(await page.evaluate(() => String(getSelection())), markdown);
      await checkLayout();
      assert.deepEqual(problems, []);
      await page.close();
    });

    test("削除できなければ、画像を残して理由を出し、受け付けられたら一覧から外す", async () => {
      const { page } = await openGallery("no-preference");
      const answers = [401, 500, 404, 202];
      await page.route("**/api/images/*", (route) => route.fulfill({ status: answers.shift()! }));
      await page.getByRole("button", { name: "公開した画像" }).press("Enter");
      const rows = page.locator("dialog li");
      await rows
        .nth(6)
        .getByRole("button", { name: /を削除$/ })
        .press("Enter");
      const confirm = page.getByRole("button", { name: /の削除を確定$/ });
      for (const text of [
        "ログインの有効期限が切れています",
        "削除できたか確認できませんでした",
        "この画像を削除できませんでした",
      ]) {
        // 一覧の下の端で失敗しても、理由とボタンが見える
        await confirm.evaluate((button) => button.scrollIntoView({ block: "end" }));
        await confirm.press("Enter");
        await page.locator(".error", { hasText: text }).waitFor();
        const list = await page.locator(".scroll").boundingBox();
        const area = await page.locator(".confirmation").boundingBox();
        assert.ok(list && area);
        assert.ok(list.y <= area.y && area.y + area.height <= list.y + list.height + 1, JSON.stringify([list, area]));
        assert.equal(await rows.count(), 10);
        for (const width of [320, 390, 641, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          assert.deepEqual(await findBrokenLayouts(page), [], `${width} ${text}`);
        }
        assert.deepEqual(await findBrokenLargeLayouts(page), [], text);
        await page.setViewportSize(PC);
      }
      await confirm.press("Enter");
      await page.getByText("削除を受け付けました").waitFor();
      assert.equal(await rows.count(), 9);
      for (const width of [320, 390, 641, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        assert.deepEqual(await findBrokenLayouts(page), [], String(width));
      }
      assert.deepEqual(await findBrokenLargeLayouts(page), []);
      await page.close();
    });

    test("1 日に使える回数を超えたら、どの操作でも、いつ使えるかを出す", async () => {
      const { page } = await openGallery("no-preference");
      // ログインの確認まで断らないように、確認が終わるのを待つ
      await page.getByRole("button", { name: "ログアウト" }).waitFor();
      let isLimited = true;
      await page.route("**/api/**", async (route) => {
        if (!isLimited) return route.fallback();
        const acceptsJson = (await route.request().headerValue("accept")) === "application/json";
        return route.fulfill({ status: 429, ...(acceptsJson ? { json: LIMITED } : { body: LIMITED_HTML }) });
      });
      const check = async (place: Locator, title: string) => {
        await place.locator(".error", { hasText: title }).waitFor();
        const lines = await place.locator("p").allTextContents();
        const detail = "今日使える回数の上限に達しました。日本時間の 9 時を過ぎると、また使えます。";
        assert.deepEqual(
          lines.map((line) => line.replaceAll("\u{a0}", " ")),
          [title, detail],
        );
        for (const width of [320, 390, 641, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          assert.deepEqual(await findBrokenLayouts(page), [], `${width} ${title}`);
          assert.deepEqual(await measureOverflow(page), [0, 0], `${width} ${title}`);
        }
        await page.setViewportSize(PC);
      };
      const notice = page.locator(".message");

      await page.getByRole("button", { name: "ログアウト" }).click();
      await check(notice, "ログアウトできませんでした");

      await page.getByRole("button", { name: "公開した画像" }).click();
      await check(page.locator('.more [role="status"]'), "公開した画像を読み込めませんでした");
      // また使えるようになれば、そのまま続けられる
      isLimited = false;
      await page.getByRole("button", { name: "もう一度読み込む" }).click();
      const rows = page.locator("dialog li");
      await rows.nth(9).waitFor();
      isLimited = true;
      await rows
        .first()
        .getByRole("button", { name: /を削除$/ })
        .click();
      await page.getByRole("button", { name: /の削除を確定$/ }).click();
      await check(page.locator('.confirmation [role="status"]'), "この画像を削除できませんでした");
      assert.equal(await rows.count(), 10);
      await page.getByRole("button", { name: "閉じる" }).click();
      // 一覧が開いている間に渡したファイルは開かないので、閉じるのを待つ
      await rows.first().waitFor({ state: "detached" });

      await open(page, gif);
      await page.getByRole("button", { name: "GIF を作成" }).click();
      await page.getByRole("button", { name: "公開する" }).click();
      await check(notice, "公開できませんでした");
      await page.getByRole("button", { name: "公開する", disabled: false }).waitFor();

      await page.reload();
      await check(notice, "ログインの状態を確認できませんでした");
      await page.getByRole("button", { name: "GitHub でログイン" }).click();
      await check(notice, "ログインを開始できませんでした");
      await page.close();
    });

    test("動きを減らす設定の人には、一覧の画像を自動で読み込まない", async () => {
      const { page, problems, loaded } = await openGallery("reduce");
      await page.getByRole("button", { name: "公開した画像" }).click();
      const links = page.locator("dialog li").getByRole("link", { name: / の Looks good の画像を表示$/ });
      await links.first().waitFor();
      assert.equal(await links.count(), 9);
      for (const width of [320, 390, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        assert.deepEqual(await findBrokenLayouts(page), [], String(width));
      }
      assert.deepEqual(loaded, []);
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
