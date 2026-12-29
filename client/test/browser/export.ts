// 画像を開いて、書き出した GIF を保存するまでを、本物のブラウザで操作する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { type Browser, type BrowserType, chromium, firefox, type Page, webkit } from "playwright-core";
import { start } from "../../../server/test/server/build_output.ts";
import * as login_failure from "../../build/dev/javascript/core/core/login_failure.mjs";
import * as publish_failure from "../../build/dev/javascript/core/core/publish_failure.mjs";
import * as account from "../../build/dev/javascript/client/client/account.mjs";
import * as screen from "../../build/dev/javascript/client/client/page.mjs";
import * as open_error from "../../build/dev/javascript/client/client/platform/open_error.mjs";
import {
  ExportedGif$ExportedGif,
  PublishError$Refused,
  PublishError$RequestFailed,
} from "../../build/dev/javascript/client/client/publish.mjs";
import { Option$None, Option$Some } from "../../build/dev/javascript/gleam_stdlib/gleam/option.mjs";
import { to_string } from "../../build/dev/javascript/lustre/lustre/element.mjs";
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

const open = (page: Page, file: File) => page.getByLabel("画像を選択").setInputFiles(file);

// 全部の知らせと、ログインの状態ごとの画面の HTML
function createScreens(): string[] {
  const gif = (bytes: number, frames = 1) => ExportedGif$ExportedGif(new Blob(), "blob:a", bytes, frames, "a");
  const publishErrors = [
    PublishError$RequestFailed(),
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
    screen.Notice$Publishing(),
    ...publishErrors.map((error) => screen.Notice$FailedToPublish(gif(1), error)),
    screen.Notice$Published(gif(1), `https://img.example/i/${"a".repeat(26)}.gif`),
    ...[
      login_failure.LoginFailure$Cancelled(),
      login_failure.LoginFailure$NotStarted(),
      login_failure.LoginFailure$Failed(),
      login_failure.LoginFailure$TooManyTries(),
      login_failure.LoginFailure$NotInvited(),
    ].map((failure) => screen.Notice$ReturnedWithoutLogin(failure)),
    screen.Notice$FailedToCheckLogin(),
    screen.Notice$FailedToStartLogin(),
    screen.Notice$FailedToLogOut(),
  ];
  const image = Option$Some(screen.Image$Still("長い名前のスクリーンショット 2026-12-29.png"));
  return [
    ...notices.map((notice) => screen.Model$Model(image, Option$Some(notice), account.Account$LoggedIn())),
    ...[account.Account$LoggedOut(), account.Account$LoggedIn()].map((state) =>
      screen.Model$Model(Option$None(), Option$None(), state),
    ),
  ].map((model) => to_string(screen.view(model)));
}

// 画面の HTML を順に出し、途中で折り返した言葉と、助詞などで始まる行と、画面からはみ出すか重なった部品を返す
const findBrokenLayouts = (page: Page, screens: string[]) =>
  page.evaluate((screens) => {
    const problems: string[] = [];
    // Firefox は x と width を別々に丸めるので、足した right が 0.0001px ほどずれる。
    // 部品の位置は 1/60px か 1/64px の単位で決まるので、重なりとはみ出しは、この幅より必ず大きい
    const rounding = 0.01;
    for (const screen of screens) {
      document.querySelector("#app")!.innerHTML = screen;
      const texts = document.createTreeWalker(document.querySelector("#app")!, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const { currentNode: node } = texts;
        // URL とファイル名は、どこで折り返してもよい
        if (/\.(gif|png)$/.test(node.nodeValue!)) continue;
        // 空白と wbr と、「 の前だけで折り返す。wbr の前後は、別のノードになっている
        for (const word of node.nodeValue!.matchAll(/「?[^ 「]+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          const lines = [...range.getClientRects()];
          if (lines.some((line, index) => index > 0 && line.left < lines[index - 1]!.right - 1)) problems.push(word[0]);
        }
      }
      for (const paragraph of document.querySelectorAll("p")) {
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
      for (const selector of ["header.bar", ".notice", ".actions"]) {
        let left = 0;
        for (const part of document.querySelectorAll(`${selector} > :not(h1)`)) {
          const box = part.getBoundingClientRect();
          if (box.width === 0) continue;
          const isStacked = selector === ".notice" && getComputedStyle(part.parentElement!).flexDirection === "column";
          const isOverlapped = box.left < (isStacked ? 0 : left) - rounding;
          if (isOverlapped || box.right > innerWidth + rounding) problems.push(part.outerHTML);
          left = box.right;
        }
      }
      if (document.documentElement.scrollWidth > innerWidth) problems.push(screen);
    }
    return problems;
  }, screens);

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
      assert.deepEqual(problems, []);
      await page.close();
    });

    // 本物の API は GitHub でのログインが要るので、応答だけを偽物にする
    test("書き出した GIF を発行し、URL を出す", async () => {
      const { page, problems } = await openPage(browser, PC, "reduce");
      const url = `https://img.example/i/${"a".repeat(26)}.gif`;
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
      await page.getByText(url, { exact: true }).waitFor();
      await checkLayout(false);
      // URL は同じ行に続き、狭い画面では、途中より先に、前で折り返す
      for (const [width, isSameLine] of [
        [320, false],
        [390, false],
        [1440, true],
      ] as const) {
        await page.setViewportSize({ width, height: 844 });
        const [text, link] = await page.locator(".message p").evaluate((paragraph) =>
          [paragraph.firstChild!, paragraph.querySelector(".url")!.firstChild!].map((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            const { left, top, bottom } = range.getBoundingClientRect();
            return { left, top, bottom };
          }),
        );
        assert.ok(text && link);
        if (isSameLine) assert.ok(link.left > text.left && link.top < text.bottom - 1, String(width));
        else assert.ok(link.left === text.left && link.top >= text.bottom - 1, String(width));
      }
      // 1 回押すと、前の文や空白を入れずに、URL だけが選ばれる
      await page.locator(".url").click();
      assert.equal(await page.evaluate(() => String(getSelection())), url);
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
