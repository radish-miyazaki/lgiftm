//// 本人の画像を削除する

import core/image_id.{type ImageId}
import gleam/list
import server/delivery
import server/image/record
import server/image/upload
import server/platform/d1.{type BatchError, type Database}
import server/platform/promise.{type Promise}
import server/platform/r2.{type Bucket}

/// 1 つの bucket から画像を消す処理。画像がなくても成功とする。失敗の理由は、ログに書く文
pub type Erase =
  fn(ImageId) -> Promise(Result(Nil, String))

/// 画像が入ることのある、全部の bucket
pub type Buckets {
  Buckets(public: Erase, stopped: Erase, uploads: Erase)
}

pub type DeleteError {
  /// 本人の画像がない。ほかの人の画像も、ID の形が違うときも、区別しない
  NotFound
  /// D1 が失敗し、削除が始まったかが分からない。同じ操作をやり直せる
  NotConfirmed(error: BatchError)
  /// 削除は始まり、元には戻らないが、画像が残っている bucket がある。同じ操作をやり直せる。
  /// reasons はログに書く文で、画面には出さない
  NotErased(reasons: List(String))
}

/// bucket ごとの消す処理を作る。キーは、公開用と停止用で同じ
pub fn buckets(
  public public: Bucket,
  stopped stopped: Bucket,
  uploads uploads: Bucket,
) -> Buckets {
  Buckets(
    public: fn(id) { r2.delete(public, delivery.key(id)) },
    stopped: fn(id) { r2.delete(stopped, delivery.key(id)) },
    uploads: fn(id) { r2.delete(uploads, upload.key(id)) },
  )
}

/// 削除する状態にしてから、全部の bucket の画像を消す。
/// 行と合計の容量は、時間をおいて、もう一度全部の bucket から消した後に、cleanup.finish_group で片付ける
pub fn delete(
  database: Database,
  account_id: Int,
  id id: String,
  from buckets: Buckets,
  now now: Int,
) -> Promise(Result(Nil, DeleteError)) {
  case image_id.parse(id) {
    Error(Nil) -> promise.resolve(Error(NotFound))
    Ok(id) -> {
      use is_found <- promise.try(
        record.start_deleting(database, id, account_id, now:)
        |> promise.map_error(NotConfirmed),
      )
      case is_found {
        True -> erase_all(id, from: buckets) |> promise.map_error(NotErased)
        False -> promise.resolve(Error(NotFound))
      }
    }
  }
}

/// どこにあるかは調べずに、全部の bucket から消す。1 つが失敗しても残りを続け、失敗の理由を全部返す
pub fn erase_all(
  id: ImageId,
  from buckets: Buckets,
) -> Promise(Result(Nil, List(String))) {
  // 表示が早く止まるように、公開用から始める
  let Buckets(public:, stopped:, uploads:) = buckets
  use public_failures <- promise.chain(erase_from(public, "公開用", id))
  use stopped_failures <- promise.chain(erase_from(stopped, "停止用", id))
  use upload_failures <- promise.map(erase_from(uploads, "検査前", id))
  case list.flatten([public_failures, stopped_failures, upload_failures]) {
    [] -> Ok(Nil)
    reasons -> Error(reasons)
  }
}

// 失敗の理由を返す。成功なら空
fn erase_from(
  erase: Erase,
  name: String,
  id: ImageId,
) -> Promise(List(String)) {
  use erased <- promise.map(promise.attempt(fn() { erase(id) }, Error))
  case erased {
    Ok(Nil) -> []
    Error(reason) -> [name <> ": " <> reason]
  }
}
