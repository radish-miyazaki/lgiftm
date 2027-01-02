import client/editor/edit.{type Edit, type Position, Edit}
import client/editor/history
import core/phrase
import gleam/list

fn to_pair(position: Position) -> #(Float, Float) {
  #(edit.x(position), edit.y(position))
}

pub fn position_stays_inside_image_test() {
  use #(x, y, expected) <- list.each([
    #(0.0, 1.0, #(0.0, 1.0)),
    #(0.25, 0.75, #(0.25, 0.75)),
    #(-0.01, 1.01, #(0.0, 1.0)),
    #(1.01, -0.01, #(1.0, 0.0)),
  ])
  assert to_pair(edit.new_position(x:, y:)) == expected
}

pub fn move_test() {
  let moved = edit.move(edit.initial, right: 0.25, down: -0.125)
  assert to_pair(moved.position) == #(0.75, 0.375)
  assert moved.phrase == phrase.Lgtm
  assert to_pair(edit.move(moved, right: 9.0, down: -9.0).position)
    == #(1.0, 0.0)
}

pub fn drag_beyond_edge_and_back_test() {
  let history = history.new(edit.initial)
  let outside =
    history
    |> history.begin
    |> history.change(edit.move(_, right: 3.0, down: 0.0))
  assert to_pair(history.current(outside).position) == #(1.0, 0.5)
  // 指が画像の中に戻ると、文字も指に合わせた位置に戻る
  let inside = history.change(outside, edit.move(_, right: 0.25, down: 0.0))
  assert to_pair(history.current(inside).position) == #(0.75, 0.5)
  // 元の位置で離すと、履歴に残らない
  assert outside
    |> history.change(edit.move(_, right: 0.0, down: 0.0))
    |> history.finish
    == history
}

pub fn undo_restores_each_setting_test() {
  let choose = fn(edit: Edit) { Edit(..edit, phrase: phrase.ShipIt) }
  let chosen = history.new(edit.initial) |> history.apply(choose)
  let moved = history.apply(chosen, edit.move(_, right: 0.25, down: 0.25))
  assert history.current(chosen) == Edit(..edit.initial, phrase: phrase.ShipIt)
  assert history.current(moved)
    == Edit(
      ..history.current(chosen),
      position: edit.new_position(x: 0.75, y: 0.75),
    )
  assert history.current(history.undo(moved)) == history.current(chosen)
  assert history.current(history.undo(history.undo(moved))) == edit.initial
  // 選んである文言をもう一度選んでも、履歴に残らない
  assert history.apply(chosen, choose) == chosen
}
