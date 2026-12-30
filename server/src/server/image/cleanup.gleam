//// 削除中の画像と、発行の途中で止まった画像を、時間をおいて片付ける

import core/image_id.{type ImageId}
import gleam/int
import gleam/list
import gleam/result
import gleam/string
import server/image/delete.{type Buckets}
import server/image/last_run.{type Checked, FirstRun, NotRewound}
import server/image/record
import server/image/upload
import server/platform/d1.{type BatchError, type Database}
import server/platform/log
import server/platform/promise.{type Promise}
import server/platform/r2.{type Bucket, Listed}

// 1 回に、種類ごとに片付ける枚数。残りは次の回に回す
const batch_size = 20

// 1 回に調べる、検査前の画像の枚数。残りは次の回に回す
const upload_batch_size = 100

// 1 時間。これより前に置いた検査前の画像は、発行が終わったか、止まっている
const upload_seconds = 3600

pub type Report {
  /// finished は行まで消した枚数、abandoned は発行の途中から削除中にした枚数。
  /// failures はログに書く文で、画像ごとの失敗には、画像の ID が入る。
  /// 失敗した分は、次の回にやり直す
  Report(finished: Int, abandoned: Int, failures: List(String))
}

/// 1 時間ごとに 1 回呼ぶ。D1 が過去に戻されていないと確かめてから片付け、結果をログに書く。
/// 片付けを止めたか、片付けられないものがあれば False を返す。
/// now は、呼ばれる予定だった時刻で、1970 年からの秒数（UTC）
pub fn run(
  database: Database,
  images images: Bucket,
  stopped stopped: Bucket,
  uploads uploads: Bucket,
  now now: Int,
) -> Promise(Bool) {
  use compared <- promise.chain(last_run.check(database, stopped, now:))
  case compared {
    Error(error) -> {
      log.error("片付けを止めた", last_run.describe(error))
      promise.resolve(False)
    }
    Ok(FirstRun) -> {
      log.info("最初の日時を書いた", "片付けは、次の回から始める")
      promise.resolve(True)
    }
    Ok(NotRewound(checked:)) -> {
      let buckets = delete.buckets(public: images, stopped:, uploads:)
      use report <- promise.chain(clean(database, from: buckets, checked:))
      use cleaned <- promise.map(clean_uploads(uploads, checked:))
      let #(count, failures) = case cleaned {
        Ok(count) -> #(count, report.failures)
        Error(reason) -> #(0, list.append(report.failures, [reason]))
      }
      log.info(
        "片付けた",
        [
          "消し終えた " <> int.to_string(report.finished),
          "途中で止まっていた " <> int.to_string(report.abandoned),
          "検査前 " <> int.to_string(count),
        ]
          |> string.join("、"),
      )
      list.each(failures, log.error("片付けられない", _))
      failures == []
    }
  }
}

/// 削除中のまま時間のたった画像を、bucket から消し直してから、行を消す。
/// その後で、発行の途中で止まった画像を削除中にする。その画像は、時間をおいてから、同じように片付ける。
/// D1 の行だけを見て決めるので、先に last_run.check で、D1 が過去に戻されていないことを確かめる
pub fn clean(
  database: Database,
  from buckets: Buckets,
  checked checked: Checked,
) -> Promise(Report) {
  let now = last_run.now(checked)
  use finished <- promise.chain(finish_deleting(database, buckets, now))
  use abandoned <- promise.map(abandon(database, checked))
  Report(
    finished: finished.count,
    abandoned: abandoned.count,
    failures: list.append(finished.failures, abandoned.failures),
  )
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

type Progress {
  Progress(count: Int, failures: List(String))
}

fn finish_deleting(
  database: Database,
  buckets: Buckets,
  now: Int,
) -> Promise(Progress) {
  use found <- promise.chain(record.find_deleting(
    database,
    limit: batch_size,
    now:,
  ))
  let #(ids, invalid) = split(found, "削除中の画像を探せない")
  use Erased(ids:, failures:) <- promise.chain(erase(ids, buckets))
  let failures = list.append(invalid, failures)
  // 行を消すと、残った画像を見つけられなくなるので、消し終えた画像の行だけを消す
  case ids {
    [] -> promise.resolve(Progress(count: 0, failures:))
    ids -> {
      use finished <- promise.map(record.finish_deleting(database, ids, now:))
      case finished {
        // 重なって動いた別の回が先に消した行は、数に入らない
        Ok(count) -> Progress(count:, failures:)
        Error(error) -> {
          let failure = describe("行を消せたか分からない", error)
          Progress(count: 0, failures: list.append(failures, [failure]))
        }
      }
    }
  }
}

fn abandon(database: Database, checked: Checked) -> Promise(Progress) {
  use abandoned <- promise.map(record.abandon(
    database,
    limit: batch_size,
    last_run: last_run.last_run(checked),
    now: last_run.now(checked),
  ))
  let #(ids, failures) = split(abandoned, "途中で止まった画像を削除中にできたか分からない")
  Progress(count: list.length(ids), failures:)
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
  // ids には、全部の bucket から消し終えた画像だけを入れる
  Erased(ids: List(ImageId), failures: List(String))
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
    Ok(Nil) -> Erased(..erased, ids: [id, ..erased.ids])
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
