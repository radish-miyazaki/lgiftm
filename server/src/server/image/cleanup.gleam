//// 削除中の画像と、発行の途中で止まった画像を、時間をおいて片付ける

import core/image_id.{type ImageId}
import gleam/list
import gleam/result
import gleam/string
import server/image/delete.{type Buckets}
import server/image/last_run.{type Checked}
import server/image/record
import server/image/upload
import server/platform/d1.{type BatchError, type Database}
import server/platform/log
import server/platform/promise.{type Promise}
import server/platform/r2.{type Bucket, Listed}

// 1 回に、種類ごとに片付ける枚数。残りは次の回に回す。
// 増やすと組も増えるので、1 回の片付けで動く実行の数も見て決める
const batch_size = 20

// 1 つの組の枚数。1 つの実行で使える CPU の時間は短いので、組ごとに別の実行で片付ける
const group_size = 3

// 1 回に調べる、検査前の画像の枚数。残りは次の回に回す
const upload_batch_size = 100

// 1 時間。これより前に置いた検査前の画像は、発行が終わったか、止まっている
const upload_seconds = 3600

pub type Progress {
  /// count は片付けた枚数。failures はログに書く文で、画像ごとの失敗には、画像の ID が入る。
  /// 失敗した分は、次の回にやり直す
  Progress(count: Int, failures: List(String))
}

/// 検査前の bucket を 1 回に決まった枚数まで調べ、その中の時間のたったものを消し、消した枚数を返す。
/// どれを消すかは、D1 の行を見ずに決める。失敗の理由は、ログに書く文
pub fn clean_uploads(
  uploads: Bucket,
  checked checked: Checked,
) -> Promise(Result(Int, String)) {
  let now = last_run.now(checked)
  use listed <- promise.try(
    r2.list(uploads, prefix: upload.key_prefix, limit: upload_batch_size)
    |> promise.map_error(fn(reason) { "検査前の画像を探せない: " <> reason }),
  )
  let keys = {
    use Listed(key:, uploaded_at:) <- list.filter_map(listed)
    case uploaded_at <= now - upload_seconds {
      True -> Ok(key)
      False -> Error(Nil)
    }
  }
  case keys {
    [] -> promise.resolve(Ok(0))
    _ -> {
      use deleted <- promise.map(r2.delete_many(uploads, keys))
      deleted
      |> result.replace(list.length(keys))
      |> result.map_error(fn(reason) { "古い検査前の画像を消せない: " <> reason })
    }
  }
}

/// 削除中のまま時間のたった画像を探し、組に分けて finish に渡す。finish は、別の実行で finish_group を呼ぶ関数。
/// D1 の行だけを見て決めるので、先に last_run.check で、D1 が過去に戻されていないことを確かめる
pub fn finish_deleting(
  database: Database,
  checked checked: Checked,
  finish finish: fn(List(ImageId)) -> Promise(Progress),
) -> Promise(Progress) {
  use found <- promise.chain(record.find_deleting(
    database,
    limit: batch_size,
    now: last_run.now(checked),
  ))
  let #(ids, failures) = split(found, "削除中の画像を探せない")
  // 1 つの組が失敗しても、残りを続ける
  use total, ids <- list.fold(
    list.sized_chunk(ids, group_size),
    promise.resolve(Progress(count: 0, failures:)),
  )
  use total <- promise.chain(total)
  use progress <- promise.map(finish(ids))
  Progress(
    count: total.count + progress.count,
    failures: list.append(total.failures, progress.failures),
  )
}

/// 組の画像を bucket から消し直してから、行を消す。count は、行まで消した枚数。
/// 探してからこの実行が始まるまでに、行が変わることも、運営者が片付けを止めることもあるので、
/// 先に D1 で確かめ直し、消してよいと言えない画像は、消さずに飛ばして、ID をログに書く
pub fn finish_group(
  database: Database,
  ids: List(ImageId),
  from buckets: Buckets,
  checked checked: Checked,
) -> Promise(Progress) {
  let now = last_run.now(checked)
  use confirmed <- promise.chain(record.confirm_deleting(
    database,
    ids,
    last_run: last_run.last_run(checked),
    now:,
  ))
  use Erased(ids:, failures:) <- promise.chain(case confirmed {
    Ok(confirmed) -> {
      log_skipped(ids, confirmed)
      erase(confirmed, buckets)
    }
    Error(error) -> {
      let failure = join_ids(ids) <> ": " <> describe("消してよいか分からない", error)
      promise.resolve(Erased(ids: [], failures: [failure]))
    }
  })
  // 行を消すと、残った画像を見つけられなくなるので、消し終えた画像の行だけを消す
  case ids {
    [] -> promise.resolve(Progress(count: 0, failures:))
    ids -> {
      use finished <- promise.map(record.finish_deleting(database, ids, now:))
      case finished {
        // 重なって動いた別の回が先に消した行は、数に入らない
        Ok(count) -> Progress(count:, failures:)
        Error(error) -> {
          let failure = join_ids(ids) <> ": " <> describe("行を消せたか分からない", error)
          Progress(count: 0, failures: list.append(failures, [failure]))
        }
      }
    }
  }
}

/// 発行の途中で止まった画像を削除中にする。その画像は、時間をおいてから、finish_deleting が片付ける。
/// count は、削除中にした枚数。先に last_run.check で、D1 が過去に戻されていないことを確かめる
pub fn abandon(
  database: Database,
  checked checked: Checked,
) -> Promise(Progress) {
  use abandoned <- promise.map(record.abandon(
    database,
    limit: batch_size,
    last_run: last_run.last_run(checked),
    now: last_run.now(checked),
  ))
  let #(ids, failures) = split(abandoned, "途中で止まった画像を削除中にできたか分からない")
  Progress(count: list.length(ids), failures:)
}

/// ログに書く、画像の ID の並び
pub fn join_ids(ids: List(ImageId)) -> String {
  list.map(ids, image_id.to_string) |> string.join("、")
}

// D1 で見つけた画像の ID と、失敗の理由に分ける。failure は、D1 が失敗したときの文
fn split(
  found: Result(List(Result(ImageId, String)), BatchError),
  failure: String,
) -> #(List(ImageId), List(String)) {
  case found {
    Error(error) -> #([], [describe(failure, error)])
    Ok(found) -> {
      // partition は、逆の順番で返す
      let #(ids, invalid) = result.partition(found)
      let failures = {
        use text <- list.map(list.reverse(invalid))
        text <> ": 画像の ID の形が違う"
      }
      #(list.reverse(ids), failures)
    }
  }
}

type Erased {
  // ids には、全部の bucket から消し終えた画像だけを、消した順に入れる
  Erased(ids: List(ImageId), failures: List(String))
}

// 行がなくなっていると、後から D1 で探せないので、ID を残す
fn log_skipped(ids: List(ImageId), confirmed: List(ImageId)) -> Nil {
  let skipped = {
    use id <- list.filter(ids)
    !list.contains(confirmed, id)
  }
  case skipped {
    [] -> Nil
    _ -> log.info("消さずに飛ばした", join_ids(skipped))
  }
}

// 1 枚ずつ順に、全部の bucket から消す。1 枚が失敗しても、残りを続ける
fn erase(ids: List(ImageId), buckets: Buckets) -> Promise(Erased) {
  use erased, id <- list.fold(
    ids,
    promise.resolve(Erased(ids: [], failures: [])),
  )
  use erased <- promise.chain(erased)
  use result <- promise.map(delete.erase_all(id, from: buckets))
  case result {
    Ok(Nil) -> Erased(..erased, ids: list.append(erased.ids, [id]))
    Error(reasons) -> {
      // どの画像の失敗かが分かるように、理由の前に ID を付ける
      let failures = {
        use reason <- list.map(reasons)
        image_id.to_string(id) <> ": " <> reason
      }
      Erased(..erased, failures: list.append(erased.failures, failures))
    }
  }
}

fn describe(failure: String, error: BatchError) -> String {
  failure <> ": " <> d1.describe(error)
}
