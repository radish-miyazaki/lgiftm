import client/editor/history.{type History}
import gleam/int
import gleam/list

fn add(history: History(Int), amount: Int) -> History(Int) {
  history.apply(history, int.add(_, amount))
}

// 履歴の中の値を、次に戻る順に並べる
fn undo_all(history: History(Int)) -> List(Int) {
  case history.can_undo(history) {
    True -> {
      let previous = history.undo(history)
      [history.current(previous), ..undo_all(previous)]
    }
    False -> []
  }
}

fn repeat(history: History(a), times: Int, step: fn(History(a)) -> History(a)) {
  list.repeat(Nil, times)
  |> list.fold(history, fn(history, _) { step(history) })
}

pub fn new_history_is_empty_test() {
  let history = history.new(1)
  assert history.current(history) == 1
  assert !history.can_undo(history)
  assert !history.can_redo(history)
  assert history.undo(history) == history
  assert history.redo(history) == history
}

pub fn undo_and_redo_test() {
  let history = history.new(0) |> add(1) |> add(10)
  let undone = history.undo(history)
  assert history.current(undone) == 1
  assert history.current(history.undo(undone)) == 0
  assert !history.can_undo(history.undo(undone))
  assert undone |> history.undo |> history.redo |> history.redo == history
  assert !history.can_redo(history)
}

pub fn drag_is_one_operation_test() {
  let moving =
    history.new(5)
    |> history.begin
    |> history.change(int.add(_, 1))
    |> history.change(int.add(_, 2))
    |> history.change(int.add(_, 3))
  // 足すのは、始めたときの値に対して
  assert history.current(moving) == 8
  let finished = history.finish(moving)
  assert history.current(finished) == 8
  assert undo_all(finished) == [5]
}

pub fn begin_while_moving_keeps_start_value_test() {
  let history =
    history.new(5)
    |> history.begin
    |> history.change(int.add(_, 1))
    |> history.begin
  assert history.current(history) == 6
  let finished = history |> history.change(int.add(_, 20)) |> history.finish
  assert history.current(finished) == 25
  assert undo_all(finished) == [5]
}

pub fn cancelled_operation_is_discarded_test() {
  let before = history.new(0) |> add(1) |> add(2) |> history.undo
  let cancelled =
    before
    |> history.begin
    |> history.change(int.add(_, 100))
    |> history.cancel
  // やり直す値も残る
  assert cancelled == before
  // 指を全部離すまでに届く動きは、何も変えない
  assert history.change(cancelled, int.add(_, 100)) == before
  assert history.finish(cancelled) == before
}

pub fn unchanged_value_is_not_recorded_test() {
  let before = history.new(0) |> add(1) |> add(2) |> history.undo
  assert add(before, 0) == before
  // 触れて離しただけ
  assert before |> history.begin |> history.finish == before
  // 動かして、元の所に戻した
  assert before
    |> history.begin
    |> history.change(int.add(_, 7))
    |> history.change(int.add(_, 0))
    |> history.finish
    == before
}

pub fn new_operation_clears_redo_test() {
  let history = history.new(0) |> add(1) |> history.undo
  assert history.can_redo(history)
  let edited = add(history, 5)
  assert !history.can_redo(edited)
  assert history.current(history.redo(edited)) == 5
  assert undo_all(edited) == [0]
}

pub fn undo_is_limited_test() {
  let full = repeat(history.new(0), 100, add(_, 1))
  let first = repeat(full, 100, history.undo)
  assert history.current(first) == 0
  assert !history.can_undo(first)
  assert repeat(first, 100, history.redo) == full

  // 101 回目で、いちばん古い値がなくなる
  let over = add(full, 1)
  let first = repeat(over, 100, history.undo)
  assert history.current(first) == 1
  assert !history.can_undo(first)
}

pub fn other_operation_finishes_drag_test() {
  let moving =
    history.new(0) |> add(1) |> history.begin |> history.change(int.add(_, 10))
  let undone = history.undo(moving)
  assert history.current(undone) == 1
  assert history.current(history.redo(undone)) == 11
  // 指が触れたままでも、次に触れるまでは動かない
  assert history.change(undone, int.add(_, 20)) == undone
  assert undo_all(add(moving, 100)) == [11, 1, 0]
}

pub fn first_drag_can_be_undone_test() {
  let touching = history.new(0) |> history.begin
  assert !history.can_undo(touching)
  let moving = history.change(touching, int.add(_, 10))
  assert history.can_undo(moving)
  assert history.current(history.undo(moving)) == 0
}

pub fn redo_while_dragging_test() {
  let touching = history.new(0) |> add(1) |> history.undo |> history.begin
  assert history.can_redo(touching)
  assert history.current(history.redo(touching)) == 1

  let moving = history.change(touching, int.add(_, 10))
  assert !history.can_redo(moving)
  assert history.redo(moving) == history.finish(moving)
}

pub fn another_image_keeps_value_and_clears_history_test() {
  let history = history.new(0) |> add(1) |> add(2) |> history.undo
  let opened = history.new(history.current(history))
  assert history.current(opened) == 1
  assert !history.can_undo(opened)
  assert !history.can_redo(opened)
}
