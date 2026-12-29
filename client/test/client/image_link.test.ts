// 公開した画像の URL と Markdown。
import assert from "node:assert/strict";
import { test } from "node:test";
import { is_image_url, to_markdown } from "../../build/dev/javascript/client/client/image_link.mjs";
import { Phrase$LooksGood, Phrase$ShipIt } from "../../build/dev/javascript/core/core/phrase.mjs";

Object.assign(globalThis, { IMAGE_ORIGIN: "https://img.example" });
const ID = "a".repeat(26);
const IMAGE = `https://img.example/i/${ID}.gif`;

test("この環境の画像の URL だけを通す", () => {
  assert.equal(is_image_url(IMAGE), true);
  for (const url of [
    "",
    "/",
    ID,
    `/i/${ID}.gif`,
    `http://img.example/i/${ID}.gif`,
    `https://img-other.example/i/${ID}.gif`,
    `https://img.example.other/i/${ID}.gif`,
    `https://img.example/${ID}.gif`,
    `https://img.example/i/${ID}`,
    `https://img.example/i/${ID}.png`,
    `https://img.example/i/${ID.slice(1)}.gif`,
    `https://img.example/i/../${ID}.gif`,
    `${IMAGE}?a`,
    `${IMAGE})`,
    ` ${IMAGE}`,
    `${IMAGE}\n`,
  ]) {
    assert.equal(is_image_url(url), false, url);
  }
});

test("貼り付けると、選んだ文言の付いた画像になる", () => {
  assert.equal(to_markdown(IMAGE, Phrase$ShipIt()), `![Ship it!](${IMAGE})`);
  assert.equal(to_markdown(IMAGE, Phrase$LooksGood()), `![Looks good](${IMAGE})`);
});
