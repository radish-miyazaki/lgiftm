// 環境ごとの、画面と画像のホスト名
type Hosts = { screen: string; image: string };

export const STAGING: Hosts = { screen: "staging.lgiftm.app", image: "img-staging.lgiftm.app" };
export const PRODUCTION: Hosts = { screen: "lgiftm.app", image: "img.lgiftm.app" };
