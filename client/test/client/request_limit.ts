// Cloudflare が API の前で断ったときの応答。https://www.cloudflare.com/cdn-cgi/error/1027 を、
// accept を付けて読んだときと同じ形にし、要求ごとに変わる項目を除いた。
export const LIMITED = {
  type: "https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/",
  title: "Error 1027: This website has been temporarily rate limited",
  status: 429,
  detail: "The site owner has exceeded their Workers free tier daily request limit. The limit resets at midnight UTC.",
  error_code: 1027,
  error_name: "workers_daily_limit",
  error_category: "rate_limit",
  cloudflare_error: true,
  retryable: false,
  owner_action_required: true,
};

// accept を付けずに読んだときの応答
export const LIMITED_HTML =
  '<!DOCTYPE html><title>This website has been temporarily rate limited</title><h2 class="cf-subheadline">Error 1027</h2>';

export const limit = () => Response.json(LIMITED, { status: 429 });
