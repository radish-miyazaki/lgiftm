import client/motion/motion.{Pose}
import gleam/float
import gleam/list

fn is_near(value: Float, expected: Float) -> Bool {
  float.absolute_value(value -. expected) <. 0.002
}

pub fn entrance_ends_with_settled_pose_test() {
  let settled = Pose(y: 0.0, scale: 1.0, angle: 0.0, opacity: 1.0, letters: 4)
  assert motion.settled(4) == settled
  assert motion.fade(4, 1.0) == settled
  assert motion.zoom(4, 1.0) == settled
  assert motion.slide(4, 1.0) == settled
}

// 半分の時刻では、8 分の 7 まで進んでいる
pub fn entrance_slows_down_test() {
  let faded = motion.fade(4, 0.5)
  assert faded == Pose(..motion.settled(4), opacity: 0.875)
  let zoomed = motion.zoom(4, 0.5)
  assert is_near(zoomed.scale, 0.925)
  assert zoomed == Pose(..faded, scale: zoomed.scale)
  assert motion.slide(4, 0.5) == Pose(..faded, y: 0.125)
}

pub fn sway_leans_both_ways_test() {
  let turns = [
    #(0.0, 0.0),
    #(1.0 /. 12.0, 2.0),
    #(0.25, 4.0),
    #(0.5, 0.0),
    #(7.0 /. 12.0, -2.0),
    #(0.75, -4.0),
  ]
  use #(turn, angle) <- list.each(turns)
  let pose = motion.sway(4, turn)
  assert float.absolute_value(pose.angle -. angle) <. 0.01
  assert pose == Pose(..motion.settled(4), angle: pose.angle)
}

pub fn bounce_goes_up_and_comes_back_test() {
  assert motion.bounce(4, 0.0) == motion.settled(4)
  assert motion.bounce(4, 0.5) == Pose(..motion.settled(4), y: -0.25)
  assert motion.bounce(4, 0.25) == motion.bounce(4, 0.75)
}

pub fn letter_counts_skip_spaces_test() {
  assert motion.letter_counts("LGTM") == [1, 2, 3, 4]
  assert motion.letter_counts("Ship it!") == [1, 2, 3, 4, 6, 7, 8]
  assert motion.letter_counts("") == []
}
