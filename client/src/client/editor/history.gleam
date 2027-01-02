//// 「元に戻す」と「やり直す」の履歴と、指などで動かしている途中の値
////
//// begin で始め、値が動くたびに change、終わったら finish、途中でやめるなら cancel を呼ぶ。
//// 選ぶだけで終わる操作は apply を呼ぶ。
//// 動かしている途中に apply、undo、redo を呼ぶと、先に finish を行う

import gleam/list
import gleam/option.{type Option, None, Some}

/// 戻せる回数
const max_undo_count = 100

pub opaque type History(value) {
  History(
    /// 確定した値。動かしている途中は、始めたときの値のまま変えない
    settled: value,
    /// 動かしている途中に、画面に出す値
    moving: Option(value),
    /// 前の値。新しい順
    past: List(value),
    /// 戻す前の値。次にやり直す順
    future: List(value),
  )
}

/// 履歴は空。別の画像を開いたときも、これで作り直す
pub fn new(value: value) -> History(value) {
  History(settled: value, moving: None, past: [], future: [])
}

/// 画面に出す値
pub fn current(history: History(value)) -> value {
  option.unwrap(history.moving, history.settled)
}

/// 操作を始めるときに呼ぶ。2 本指の操作では、1 本目の指が触れたときだけ呼ぶ。
/// undo の後に 2 本目の指で呼ぶと、取り消した動きがもう一度当たる。
/// 別の部品の操作を始めるときは、前の操作を失わないように、先に finish を呼ぶ
pub fn begin(history: History(value)) -> History(value) {
  History(..history, moving: Some(current(history)))
}

/// move には、始めたときの値が渡る。前の change からの差ではなく、始めたときからの動きの合計を当てる。
/// cancel の後に届いた指の動きを無視するため、begin の前に呼んでも何も変わらない
pub fn change(
  history: History(value),
  move: fn(value) -> value,
) -> History(value) {
  case history.moving {
    Some(_) -> History(..history, moving: Some(move(history.settled)))
    None -> history
  }
}

/// 値が変わっていれば、1 回の操作として履歴に入れる
pub fn finish(history: History(value)) -> History(value) {
  let value = current(history)
  case value == history.settled {
    True -> cancel(history)
    False ->
      History(
        settled: value,
        moving: None,
        past: list.take([history.settled, ..history.past], max_undo_count),
        future: [],
      )
  }
}

/// 始めたときの値に戻す
pub fn cancel(history: History(value)) -> History(value) {
  History(..history, moving: None)
}

pub fn apply(
  history: History(value),
  edit: fn(value) -> value,
) -> History(value) {
  history |> finish |> begin |> change(edit) |> finish
}

pub fn undo(history: History(value)) -> History(value) {
  let history = finish(history)
  case history.past {
    [previous, ..past] ->
      History(settled: previous, moving: None, past:, future: [
        history.settled,
        ..history.future
      ])
    [] -> history
  }
}

pub fn redo(history: History(value)) -> History(value) {
  let history = finish(history)
  case history.future {
    [next, ..future] ->
      History(
        settled: next,
        moving: None,
        past: [history.settled, ..history.past],
        future:,
      )
    [] -> history
  }
}

pub fn can_undo(history: History(value)) -> Bool {
  finish(history).past != []
}

pub fn can_redo(history: History(value)) -> Bool {
  finish(history).future != []
}
